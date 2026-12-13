"""Compare two MSI CPU logs offline. Only relative times and readings enter the report."""

import argparse
import csv
from dataclasses import dataclass, field
from datetime import datetime
import math
from pathlib import Path
import re


HOT = 90


def timestamp(value):
    """MSI uses .NET ISO timestamps with seven fractional digits and an offset."""
    value = value.strip()
    if 'T' not in value and ' ' not in value:
        raise ValueError('시작 시각은 날짜와 시간을 함께 입력하세요. 예) 2026-12-14T13:00:00+09:00')
    value = re.sub(r'(\.\d{6})\d+', r'\1', value).replace('Z', '+00:00')
    # Naive ISO input is interpreted in the computer's local timezone.
    return datetime.fromisoformat(value).timestamp()


def rows(path, required):
    with path.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream, strict=True)
        headers = reader.fieldnames or []
        if not set(required).issubset(headers) or len(headers) != len(set(headers)):
            raise ValueError('CSV 열 이름을 확인하세요. 필요한 열은 ' + ', '.join(required) + '입니다.')
        yield from reader


@dataclass
class Run:
    start: float
    segments: list = field(default_factory=list)
    covered: float = 0
    hot: float = 0
    peak: float = 0
    samples: int = 0


def read_run(path, start=None, seconds=600, max_gap=5):
    """Count each trusted interval once, using the earlier sample until the next."""
    run = Run(start)
    previous = None
    last_stamp = None
    for row in rows(path, ('TimestampLocal', 'PackageC')):
        try:
            stamp = timestamp(row.get('TimestampLocal') or '')
        except (ValueError, OverflowError, OSError):
            previous = None
            continue
        if start is not None and stamp < start:
            continue
        if last_stamp is not None and stamp < last_stamp:
            raise ValueError('시각이 역순인 행이 있습니다. CPU 로그를 시간순으로 정렬하세요.')
        try:
            value = float(row['PackageC'])
            if (not math.isfinite(value) or not 0 <= value <= 140 or
                    (row.get('Errors') or '').strip() or None in row or None in row.values()):
                raise ValueError
        except (ValueError, TypeError):
            previous = None
            continue
        if last_stamp == stamp:
            continue
        last_stamp = stamp
        if run.start is None:
            run.start = stamp
        t = stamp - run.start
        connected = previous is not None and t - previous[0] <= max_gap
        if connected:
            until = min(t, seconds)
            dt = until - previous[0]
            run.covered += dt
            if previous[1] > HOT:
                run.hot += dt
            if t > seconds:
                # Clip only the final interval. Never include a post-window peak.
                run.segments[-1].append((until, previous[1]))
        if t > seconds:
            break
        if not connected:
            run.segments.append([])
        run.segments[-1].append((t, value))
        run.samples += 1
        run.peak = max(run.peak, value)
        previous = (t, value)
        if t == seconds:
            break
    if run.covered <= 0:
        raise ValueError('유효한 CPU 측정 구간이 없습니다. 로그 시각, 시작 시각, 측정 간격을 확인하세요.')
    return run


def read_usb(path, start, seconds):
    events = []
    for line, row in enumerate(rows(path, ('at', 'step', 'automatic')), 2):
        try:
            t = int(row['at']) / 1000 - start
            step = int(row['step'])
            mode = row['automatic'].strip().lower()
            if step not in (-1, 1) or mode not in ('true', 'false') or None in row:
                raise ValueError
        except (TypeError, AttributeError, ValueError, OverflowError):
            raise ValueError(f'USB CSV의 {line}번째 행을 확인하세요.') from None
        if 0 <= t <= seconds:
            events.append((t, step, mode == 'true'))
    return sorted(events, key=lambda event: event[0])


def clock(t):
    mins, secs = divmod(round(t), 60)
    return f'{mins:02d}:{secs:02d}'


def event_text(event):
    t, step, automatic = event
    return f'{clock(t)} · {"자동" if automatic else "수동"} {"+" if step > 0 else "−"}'


def chart(runs, events, seconds):
    values = [value for run in runs for segment in run.segments for _, value in segment]
    low = max(0, 10 * math.floor((min(min(values), HOT) - 2) / 10))
    high = 10 * math.ceil((max(max(values), HOT) + 2) / 10)

    def x(t):
        return 52 + 750 * t / seconds

    def y(c):
        return 276 - 240 * (c - low) / (high - low)

    parts = ['<svg viewBox="0 0 850 332" role="img" aria-label="경과 시간에 따른 CPU 패키지 온도 비교">']
    for value in range(low, high + 1, 10):
        py = y(value)
        color = '#ad4246' if value == HOT else '#dce2e5'
        parts.append(f'<path d="M52 {py:.1f}h750" stroke="{color}" stroke-dasharray="4 3"/>'
                     f'<text x="43" y="{py+4:.1f}" text-anchor="end">{value}°</text>')
    count = min(5, seconds)
    for i in range(count + 1):
        t = i * seconds / count
        parts.append(f'<text x="{x(t):.1f}" y="302" text-anchor="middle">{clock(t)}</text>')
    for t, step, automatic in events or []:
        px = x(t)
        parts.append(f'<g><title>{event_text((t, step, automatic))}</title>'
                     f'<path d="M{px:.1f} 26V276" stroke="#975411" stroke-dasharray="2 4"/>'
                     f'<text x="{px:.1f}" y="19" text-anchor="middle">{"+" if step > 0 else "−"}</text></g>')
    for run, color in zip(runs, ('#b95821', '#00766a')):
        for segment in run.segments:
            t, value = segment[0]
            if len(segment) == 1:
                parts.append(f'<circle cx="{x(t):.1f}" cy="{y(value):.1f}" r="2" fill="{color}"/>')
                continue
            path = f'M{x(t):.1f} {y(value):.1f}' + ''.join(
                f'H{x(t):.1f}V{y(value):.1f}' for t, value in segment[1:])
            parts.append(f'<path d="{path}" stroke="{color}" stroke-width="1.8" fill="none"/>')
    return ''.join(parts) + '</svg>'


def report(minimum, auto, seconds, max_gap, events=None):
    runs = (minimum, auto)
    summaries = ''
    for label, run in zip(('최저 풍속', '자동 조절'), runs):
        summaries += (f'<tr><th>{label}</th><td>{run.peak:g}°C</td><td>{run.hot:.1f}초</td>'
                      f'<td>{run.covered:.1f}초 ({100 * run.covered / seconds:.1f}%)</td>'
                      f'<td>{run.samples}개</td></tr>')
    if min(run.covered for run in runs) < 0.95 * seconds:
        summary = '측정 범위가 95% 미만인 실험이 있어 차이를 표시하지 않았습니다. 누락된 구간을 확인해 주세요.'
    else:
        summary = (f'자동 조절 시 최저 풍속 대비 최고 온도 {auto.peak - minimum.peak:+.1f}°C, '
                   f'{HOT}°C 초과 시간 {auto.hot - minimum.hot:+.1f}초')
    usb = 'USB 기록을 첨부하지 않았습니다.'
    if events is not None:
        usb = '　 / 　'.join(map(event_text, events)) or '자동 조절 구간에 해당하는 전송 기록이 없습니다.'
    return f"""<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DESK TWIN · 냉각 비교</title>
<style>
body{{margin:0 auto;padding:4vw;max-width:940px;color:#172f39;font:16px/1.65 system-ui,sans-serif;word-break:keep-all}}
header{{color:#00766a;letter-spacing:.14em;font-weight:800}}h1{{margin:.3em 0;line-height:1.3}}
h2{{font-size:1.1em;margin:1.4em 0 .3em}}p{{margin:.4em 0}}strong{{display:block;background:#edf6f3;padding:1em;border-left:4px solid #00766a}}
section{{overflow:auto}}table{{width:100%;border-collapse:collapse;white-space:nowrap;font-variant-numeric:tabular-nums}}
th,td{{text-align:right;padding:.7em;border-bottom:1px solid #dce2e5}}th:first-child{{text-align:left}}
tbody tr:first-child th,b:first-child{{color:#b95821}}tbody tr:last-child th,b:last-child{{color:#00766a}}
svg{{width:100%;min-width:610px;display:block}}text{{font:13px system-ui;fill:#354c56}}
footer{{font-size:.91em;color:#425965;border-top:1px solid #dce2e5;margin-top:1.4em;padding-top:.8em}}
@media print{{body{{padding:0;font-size:12px}}section{{overflow:visible}}svg{{min-width:0}}}}
</style><main>
<header>DESK TWIN</header><h1>같은 작업에서 쿨링패드 풍속 비교</h1>
<p>각 {clock(seconds)} (분·초) 동안의 CPU 패키지 온도</p><strong>{summary}</strong>
<section><table><thead><tr><th>조건</th><th>최고 온도</th><th>{HOT}°C 초과</th><th>유효 측정 시간</th><th>표본</th></tr></thead>
<tbody>{summaries}</tbody></table></section>
<h2>시작 후 경과 시간과 CPU 온도</h2>
<p><b>━ 최저 풍속</b>　 <b>━ 자동 조절</b>　 붉은 점선은 {HOT}°C</p>
<section>{chart(runs, events, seconds)}</section>
<h2>자동 조절 실험 중 USB 버튼 명령</h2><p>{usb}</p>
<footer><p>MSI LaptopDiagnosticsCPU의 PackageC를 사용했습니다. 연속된 두 정상 표본 사이가 {max_gap:g}초 이내일 때만 앞 표본의 온도를 다음 표본까지 유지한 것으로 계산했습니다. 정확히 {HOT}°C인 구간과 누락 구간은 초과 시간에 포함하지 않았습니다.</p>
<p>USB 시각은 전송 기록이며 실물 풍속이나 RPM은 확인할 수 없습니다. 시작 온도와 실내 온도, 작업량에 따라 차이가 생길 수 있습니다. 이 결과는 두 실행의 관측값입니다.</p></footer>
</main></html>"""


def main(args=None):
    parser = argparse.ArgumentParser(description='MSI CPU 로그 두 구간을 비교해 오프라인 HTML로 저장합니다.')
    parser.add_argument('minimum', type=Path, help='최저 풍속 실험 CSV')
    parser.add_argument('auto', type=Path, help='자동 조절 실험 CSV')
    parser.add_argument('--min-start', type=timestamp, help='최저 풍속 시작 시각 (ISO 8601)')
    parser.add_argument('--auto-start', type=timestamp, help='자동 조절 시작 시각 (ISO 8601)')
    parser.add_argument('--seconds', type=int, default=600, help='각 실험의 길이 (기본 600초)')
    parser.add_argument('--max-gap', type=float, default=5, help='연결할 표본 간격 상한 (기본 5초)')
    parser.add_argument('--usb', type=Path, help='자동 조절 실험의 USB 명령 CSV')
    parser.add_argument('-o', '--output', type=Path, default=Path('comparison.html'))
    opts = parser.parse_args(args)
    if not 1 <= opts.seconds <= 86400 or not 0 < opts.max_gap <= 60:
        parser.error('실험 길이는 1~86400초, 허용 간격은 0초 초과 60초 이하로 지정하세요.')
    if opts.output.suffix.lower() != '.html':
        parser.error('결과 파일은 .html로 지정하세요.')
    try:
        minimum = read_run(opts.minimum, opts.min_start, opts.seconds, opts.max_gap)
        auto = read_run(opts.auto, opts.auto_start, opts.seconds, opts.max_gap)
        if opts.minimum.samefile(opts.auto) and abs(minimum.start - auto.start) < opts.seconds:
            parser.error('같은 CSV를 쓸 때는 두 실험의 시작 시각을 겹치지 않게 지정하세요.')
        events = None if opts.usb is None else read_usb(opts.usb, auto.start, opts.seconds)
        result = report(minimum, auto, opts.seconds, opts.max_gap, events)
        with opts.output.open('x', encoding='utf-8') as stream:
            stream.write(result)
    except FileExistsError:
        parser.error('결과 파일이 이미 있습니다. -o로 다른 이름을 지정하세요.')
    except (OSError, ValueError, csv.Error) as exc:
        parser.error(str(exc))
    print(f'비교 보고서 생성 완료 · {opts.output.name}')


if __name__ == '__main__':
    main()
