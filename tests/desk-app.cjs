// node tests/desk-app.cjs http://127.0.0.1:8379/ [--mobile]
// Real WebGL with a local, deterministic temperature / IMU / USB fixture.
// No actual camera, serial port, remote broker or hardware is contacted.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');

function installFixture() {
  const q = window.fixture = {cpu:62, requests:0, ports:0, writes:[], cameras:0, degrees:28, reference:15, seq:0};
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
  Object.defineProperty(navigator,'serial',{value:{async requestPort() {
    q.ports++;
    return Object.assign(new EventTarget(),{open:async()=>{},close:async()=>{},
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
    let mqtt = 0;
    await context.routeWebSocket(/.*/, socket => {mqtt++;socket.close();});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e=>{errors.push(e.message);trace(e.message);});
    if (process.env.DESK_QA_TRACE) page.on('console', e=>{
      if (e.text().startsWith('history tick')) trace(e.text());
    });
    page.setDefaultTimeout(120000);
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
      assert.equal(await log.locator('svg:visible').count(),2);
      for (const name of ['cpu','gpu','threshold','angleDeg','referenceDeg']) {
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
    await page.locator('#human-model[data-human-state=ready][data-fan-duty="35"]').waitFor();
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
    await click('[data-heat="88"]');
    await wait('#cpu-temp','88'); await wait('#fan-duty','100');
    await history('peak-cpu','88°C'); await history('peak-gpu','79°C');
    await page.waitForFunction(()=>/^(?!00:00)\d+:\d\d$/.test(
      document.querySelector('#desk-history [data-duration]').textContent));
    await range('#demo-heat',73); await wait('#fan-duty','100');
    await range('#demo-heat',72); await wait('#fan-duty','35');
    await history('cpu','72°C'); await history('gpu','63°C');
    await history('peak-cpu','88°C');
    assert.ok(await log.locator('li[data-type=cool]').count());
    trace('checking fan setting and angle departure / return');
    await click('.control-mode label:last-child'); await click('[data-duty="65"]');
    await wait('#fan-duty','65');
    // The inclination test needs consecutive readings. Stop continuous rotor
    // rendering on software WebGL while exercising the angle controls.
    await click('[data-duty="0"]'); await wait('#fan-duty','0');
    await click('#angle-tab'); await range('#demo-angle',36);
    await page.waitForFunction(()=>document.querySelector('#human-model').dataset.screenAngle==='36');
    await history('angle','36°'); await history('exits','1회');
    await history('returns','0회');
    await click('#demo-match'); await wait('#control-angle-led','초록 · 기준 일치');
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
    await click('#sensor-connect'); await wait('#cpu-temp','62');
    await click('#desk-usb summary'); await click('[data-usb="port"]');
    assert.deepEqual(await page.evaluate(()=>fixture.writes),[]);
    const beforeCommands = await page.evaluate(()=>Date.now());
    await click('[data-usb="enable"]'); await click('[data-usb="plus"]');
    await page.waitForFunction(()=>fixture.writes.length===4);
    assert.deepEqual(await page.evaluate(()=>fixture.writes),[[160,1,0,161],[160,2,0,162],[160,1,1,162],[160,1,0,161]]);
    await page.waitForFunction(()=>document.querySelector('#desk-history ol').textContent.includes('USB'));
    await history('manual','1회'); await history('automatic','0회');
    trace('checking manual commands');
    // Six manual presses plus one pair of sustained automatic steps exercise
    // the full export separately from the six most recent events in the UI.
    for (let i = 2; i <= 6; ++i) {
      await click(`[data-usb="${i%2 ? 'plus' : 'minus'}"]`);
      await history('manual',i+'회');
    }
    await range('#threshold-slider',60);
    trace('checking automatic button presses');
    await page.locator('[data-usb="auto"]').check();
    await history('automatic','1회');
    await range('#threshold-slider',75);
    await history('automatic','2회');
    const afterCommands = await page.evaluate(()=>Date.now());
    await page.locator('[data-usb="auto"]').uncheck();
    const frames = await page.evaluate(()=>fixture.writes.slice(2));
    assert.equal(frames.length,16);
    for (let i=0; i<8; ++i) {
      const channel = i % 2 + 1;
      assert.deepEqual(frames.slice(2*i,2*i+2),[[160,channel,1,161+channel],[160,channel,0,160+channel]]);
    }
    await click('[data-usb="port"]');
    trace('saving the reference through the fixture');
    await click('#angle-tab');await click('#angle-connect');await wait('#angle-current','28');
    await click('#angle-save');await wait('#angle-reference','28');
    await click('#workspace-tab');await page.locator('[data-vision="start"]').waitFor();
    await fits();
    await click('#history-tab'); await history('peak-cpu','62°C');
    await wait('#angle-current','28');
    await history('angle','28°'); await history('reference','28°');
    await history('mean-angle','28°'); await history('mean-cpu','62°C'); await history('mean-gpu','54°C');
    await history('manual','6회'); await history('automatic','2회');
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
      assert.deepEqual(command,[i%2 ? '-1' : '1',String(i>=6)]);
      previous = Number(at);
    }
    await log.locator('[data-reset]').click();
    await history('manual','0회'); await history('automatic','0회');
    assert.equal(await exportCSV.isDisabled(),true);
    assert.equal(await log.locator('li[data-type=usb]').count(),0);
    assert.equal(await page.evaluate(()=>fixture.cameras),0);
    assert.equal(context.pages().length,1);
    assert.equal(new URL(page.url()).hash,'#room=qa-integrated');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,mobile,panels:4,cameraAccess:false,usb:'mock',offlineDemo:true,
      charts:2,angleExcursions:1,angleReturns:1,csvCommands:rows.length,manual:6,automatic:2,reset:true}));
  } finally {await browser.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
