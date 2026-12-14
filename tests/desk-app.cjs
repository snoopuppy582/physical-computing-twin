// node tests/desk-app.cjs http://127.0.0.1:8379/ [--mobile]
// Real WebGL with a local, deterministic temperature / IMU / USB fixture.
// No actual camera, serial port, remote broker or hardware is contacted.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');

function installFixture() {
  const q = window.fixture = {cpu:62, requests:0, ports:0, writes:[], cameras:0, degrees:28, reference:15, seq:0};
  q.tones = 0;
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function(...args) { q.tones++; return start.apply(this,args); };
  const original = window.fetch.bind(window);
  window.fetch = async (input, opts) => {
    const u = new URL(input.url || input, location.href);
    if (u.origin !== 'http://127.0.0.1:47831' || !['/angle/reference','/temperatures','/angle','/lid'].includes(u.pathname)) return original(input, opts);
    q.requests++;
    const at = Date.now();
    if (u.pathname === '/temperatures') return Response.json({cpuC:q.cpu,gpuC:54,cpuAt:at,gpuAt:at});
    if (u.pathname === '/lid') return Response.json({at,state:'open'});
    if (u.pathname === '/angle/reference') {
      q.reference = q.degrees;
      q.ack = JSON.parse(opts.body).id;
      return Response.json({ok:true});
    }
    if (u.pathname !== '/angle') throw Error('Unexpected bridge call');
    return Response.json({state:'connected',at,device:'local-test',seq:++q.seq,angleDeg:q.degrees,
      stable:true,referenceDeg:q.reference,matched:q.degrees===q.reference,ledGreen:q.degrees===q.reference,
      ledOwner:'environment',ack:q.ack || null,result:q.ack ? 'saved' : null});
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => {
    q.cameras++; throw Error('No camera permission expected');
  };
  Object.defineProperty(navigator,'serial',{value:{async getPorts(){return []},async requestPort() {
    q.ports++;
    return Object.assign(new EventTarget(),{getInfo:()=>({usbVendorId:0x1a86,usbProductId:0x7523}),open:async()=>{},close:async()=>{},
      writable:{getWriter:()=>({write:async bytes=>q.writes.push([...bytes]),releaseLock(){}})}});
  }}});
}

async function main() {
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio']});
  const mobile = process.argv.includes('--mobile');
  const trace = message => {
    if (process.env.DESK_QA_TRACE) console.error(new Date().toISOString(), mobile ? 'mobile' : 'desktop', message);
  };
  try {
    const context = await browser.newContext({viewport: mobile ? {width:390,height:844} : {width:1280,height:760}});
    await context.addInitScript(installFixture);
    const writes = [];
    let cpu = 62;
    await context.route('**/desk-cooling-worker.mjs', async route => {
      // Worker gets an isolated navigator and a separate stub for the CPU source.
      const original = await route.fetch();
      await route.fulfill({response:original,body:`
        const mockPort = Object.assign(new EventTarget(),{
          getInfo:()=>({usbVendorId:0x1a86,usbProductId:0x7523}),
          open:async()=>{},close:async()=>{},
          writable:{getWriter:()=>({write:async b=>console.log('mock-frame '+JSON.stringify([...b])),releaseLock(){}})}
        });
        Object.defineProperty(navigator,'serial',{value:{getPorts:async()=>[mockPort]}});
      ` + await original.text()});
    });
    await context.route('**/temperatures',route=>{
      const at = Date.now();
      return route.fulfill({json:{cpuC:cpu,cpuAt:at,gpuC:54,gpuAt:at},headers:{'Access-Control-Allow-Origin':'*'}});
    });
    context.on('console',msg=>{
      if (msg.text().startsWith('mock-frame ')) writes.push(JSON.parse(msg.text().slice(11)));
    });
    let mqtt = 0;
    await context.routeWebSocket(/.*/, socket => {mqtt++;socket.close();});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e=>{errors.push(e.message);trace(e.message);});
    if (process.env.DESK_QA_TRACE) page.on('console', e=>{
      if (e.text().startsWith('history tick')) trace(e.text());
    });
    page.setDefaultTimeout(30000);
    const url = new URL('cooler.html?mode=demo&desktop=1#room=qa-integrated',process.argv[2]);
    url.searchParams.set('place', mobile ? 'away' : 'home');
    await page.goto(url.href,{waitUntil:'domcontentloaded'});
    trace('waiting for the 3D scene');
    const wait = (sel,text) => page.waitForFunction(
      ([sel,text])=>document.querySelector(sel)?.textContent.trim()===text,[sel,text],{polling:150}
    ).catch(error=>{throw new Error(`Expected ${sel} = ${text}`, {cause:error});});
    const history = (name,text) => wait(`#desk-history [data-${name}]`,text);
    const log = page.locator('#desk-history');
    const exportCSV = log.locator('[data-export]');
    const geometry = async () => {
      assert.equal(await log.locator('svg:visible').count(),3);
      for (const name of ['cpu','gpu','threshold','angleDeg','referenceDeg','rpm','target']) {
        const shape = await log.locator(`svg .dh-${name} path`).getAttribute('d');
        assert.match(shape,/^M[\d.]+ [\d.]+/);
        assert.doesNotMatch(shape,/NaN|Infinity/);
      }
    };
    const click = sel => page.locator(sel).click();
    const range = (sel,v) => page.locator(sel).evaluate((node,v)=>{
      node.value=v;node.dispatchEvent(new Event('input',{bubbles:true}));
    },v);
    const stage = page.locator('#human-model');
    const ready = () => page.locator('#human-model[data-room-state="' + (mobile ? 'away' : 'ready') + '"]').waitFor();
    const fits = async () => assert.equal(await page.evaluate(() =>
      [document.documentElement,document.querySelector('#inspector')].every(el=>el.scrollWidth <= el.clientWidth + 1)), true);
    await page.locator('#human-model[data-human-state=ready][data-fan-duty="60"]').waitFor();
    await ready();
    await fits();
    trace('checking initial inclination and thermal history');
    if (process.env.DESK_QA_TRACE) await log.evaluate(root=>{
      const read = name=>root.querySelector(`[data-${name}]`).textContent;
      let last=Date.now(), previous='';
      new MutationObserver(()=>{
        const summary=['angle','reference','exits','returns'].map(read).join(' ');
        const gap=Date.now()-last;
        if (gap>2500 || summary!==previous) console.debug('history tick',gap,summary);
        previous=summary; last=Date.now();
      }).observe(root.querySelector('[data-angle]'),{childList:true});
    });
    assert.equal(await page.locator('#desk-usb').isVisible(),false);
    await history('mode','시뮬레이션');
    await history('angle','15°');
    await history('reference','15°');
    await page.waitForFunction(()=>document.querySelector('#desk-history li[data-type=match]') !== null);
    await click('[data-heat="92"]');
    await wait('#cpu-temp','92'); await wait('#fan-duty','3500');
    await history('peak-cpu','92°C'); await history('peak-gpu','83°C');
    await history('current-rpm','3,500'); await history('target-rpm','3,500');
    await page.waitForFunction(()=>/^(?!00:00)\d+:\d\d$/.test(
      document.querySelector('#desk-history [data-duration]').textContent));
    await range('#demo-heat',88); await wait('#fan-duty','3500');
    await range('#demo-heat',72); await wait('#fan-duty','2500');
    await history('cpu','72°C'); await history('gpu','63°C');
    await history('peak-cpu','92°C');
    assert.ok(await log.locator('li[data-type=cool]').count());
    trace('checking fan setting and angle departure / return');
    await click('.control-mode label:last-child'); await click('[data-step="1"]');
    await wait('#fan-duty','2600');
    // Keep the virtual fan on while tracking the lid and checking the log.
    await click('#angle-tab');
    await page.check('#angle-cue');
    await range('#demo-angle',36);
    await page.waitForTimeout(700); // Distinct away readings must span at least 200ms.
    await page.waitForFunction(()=>document.querySelector('#human-model').dataset.screenAngle==='36');
    await history('angle','36°'); await history('exits','1회');
    await history('returns','0회');
    await click('#demo-match');
    assert.equal(await page.evaluate(()=>fixture.tones),0);
    await wait('#control-angle-led','초록 · 기준 일치');
    assert.equal(await page.evaluate(()=>fixture.tones),2);
    await history('angle','15°'); await history('returns','1회');
    await click('#workspace-tab'); await range('#chair-position',10);
    await page.waitForFunction(()=>document.querySelector('#human-model').dataset.chairZ==='-0.1');
    await click('#history-tab'); await fits();
    trace('checking demo charts and fan selection');
    assert.ok(await page.locator('#desk-history ol li').count());
    await geometry();
    assert.equal(await log.locator('[data-usb-log]').isVisible(),false);
    assert.ok(await log.locator('li[data-type=match]').count());
    assert.match(await log.locator('[data-mean-angle]').textContent(),/^\d+(?:\.\d+)?°$/);
    assert.match(await log.locator('[data-mean-cpu]').textContent(),/^\d+(?:\.\d+)?°C$/);
    await click('[data-view="fan"]');
    const box = await stage.boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await page.locator('#cooling-panel:visible').waitFor();
    await wait('#fan-duty','2600');
    await click('[data-step="-1"]'); await wait('#fan-duty','2500');
    assert.deepEqual(await page.evaluate(()=>[fixture.requests,fixture.ports,fixture.cameras]),[0,0,0]);
    assert.equal(mqtt,0);
    await click('#live-mode');
    trace('loading the live layout with the fixture bridge');
    await page.locator('#human-model[data-human-state=ready]').waitFor();
    await ready();
    await wait('#cpu-temp','—');
    await history('mode','실시간'); await history('peak-cpu','—');
    await history('mean-angle','—'); await history('returns','—');
    assert.equal(await exportCSV.isDisabled(),true);
    assert.equal(await page.evaluate(()=>fixture.ports),0);
    await page.fill('#initial-rpm','2100');
    const beforeCommands = await page.evaluate(()=>Date.now());
    await click('#sensor-connect'); await wait('#cpu-temp','62'); await wait('#fan-duty','2100');
    assert.deepEqual(writes,[[160,1,0,161],[160,2,0,162]]);
    await page.keyboard.press('ArrowRight');
    await wait('#fan-duty','2200'); await history('manual','1회'); await history('automatic','0회');
    assert.ok(await page.locator('[name=fan-mode][value=manual]').isChecked());
    for (let i = 2; i <= 6; ++i) {
      await click(i%2 ? '[data-step="1"]' : '[data-step="-1"]');
      await history('manual',i+'회');
    }
    await page.keyboard.press('ArrowDown'); await history('manual','7회');
    await click('.control-mode label:first-of-type'); await history('automatic','1회');
    await wait('#fan-duty','2100');
    const afterCommands = await page.evaluate(()=>Date.now());
    const frames = writes.slice(2);
    assert.equal(frames.length,16);
    for (let i=0; i<8; ++i) {
      const channel = i < 6 ? (i%2 ? 1 : 2) : i-5;
      assert.deepEqual(frames.slice(2*i,2*i+2),[[160,channel,1,161+channel],[160,channel,0,160+channel]]);
    }
    await click('#sensor-connect'); await wait('#sample-state','연결 대기');
    trace('saving the reference through the fixture');
    await click('#angle-tab');await click('#angle-connect');await wait('#angle-current','28');
    await click('#angle-save');await wait('#angle-reference','28');
    await click('#workspace-tab');await page.locator('[data-vision="start"]').waitFor();
    await fits();
    await click('#history-tab'); await history('peak-cpu','62°C');
    await wait('#angle-current','28');
    await history('angle','28°'); await history('reference','28°');
    await history('mean-angle','28°'); await history('mean-cpu','62°C'); await history('mean-gpu','54°C');
    await history('manual','7회'); await history('automatic','1회');
    await history('current-rpm','—'); await history('target-rpm','—');
    await history('target-count','8회');
    await geometry(); await fits();
    trace('checking the whole CSV and clearing the log');
    assert.equal(await log.locator('ol li').count(),6);
    const [download] = await Promise.all([page.waitForEvent('download'),exportCSV.click()]);
    assert.match(download.suggestedFilename(),/^desk-usb-\d+\.csv$/);
    let csv = '';
    for await (const chunk of await download.createReadStream()) csv += chunk.toString('utf8');
    const [header,...rows] = csv.trim().split(/\r?\n/);
    assert.equal(header,'at,step,automatic');
    assert.equal(rows.length,8);
    let previous = beforeCommands;
    for (const [i,row] of rows.entries()) {
      const [at,...command] = row.split(',');
      assert.match(at,/^\d{13}$/);
      assert.ok(Number(at) >= previous && Number(at) <= afterCommands);
      assert.deepEqual(command,[i<6 ? (i%2 ? '-1' : '1') : String(i===6?-1:1),String(i>=7)]);
      previous = Number(at);
    }
    await log.locator('[data-reset]').click();
    await history('manual','0회'); await history('automatic','0회');
    assert.equal(await exportCSV.isDisabled(),true);
    assert.equal(await log.locator('li[data-type=usb]').count(),0);
    assert.equal(await page.evaluate(()=>fixture.cameras),0);
    if (process.argv.includes('--home')) {
      trace('checking 32 homing pulses and automatic steps');
      await click('#cooling-tab');
      assert.equal(await page.inputValue('#initial-rpm'),'');
      writes.length = 0;
      cpu = 81;
      await click('#sensor-connect');
      await wait('#sample-state','동기화 중');
      await wait('#fan-duty','3000');
      assert.equal(writes.length,2+2*37);
      for (let i=0;i<37;i++){
        const ch = i < 32 ? 2 : 1;
        assert.deepEqual(writes.slice(2+2*i,4+2*i),[[160,ch,1,161+ch],[160,ch,0,160+ch]]);
      }
      cpu = 99;
      await wait('#fan-duty','3500');
      await page.keyboard.press('ArrowLeft');
      await wait('#fan-duty','3400');
      await page.waitForTimeout(1100);
      assert.equal(await page.textContent('#fan-duty'),'3400');
      await click('#sensor-connect');
      await wait('#sample-state','연결 대기');
      assert.deepEqual(writes.slice(-2),[[160,1,0,161],[160,2,0,162]]);
      trace('mock homing and auto/manual stop passed');
    }
    assert.equal(context.pages().length,1);
    assert.equal(new URL(page.url()).hash,'#room=qa-integrated');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,mobile,panels:4,cameraAccess:false,usb:'mock',offlineDemo:true,
      charts:3,angleExcursions:1,angleReturns:1,csvCommands:rows.length,manual:7,automatic:1,reset:true}));
  } finally {await browser.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
