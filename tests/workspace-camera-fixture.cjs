// Keep the browser's WebRTC, crypto, camera inference and app code intact.
// For local tests only, serve the invitation's HTTPS URL from the local checkout
// and pass encrypted signaling messages between isolated Playwright contexts.
const pages = 'https://snoopuppy582.github.io/physical-computing-twin/';

function installSignaling() {
  const clients = new Set();
  window.deliverSignal = (topic, data) => {
    for (const client of clients) {
      if (client.topic === topic) client.handlers.message?.(topic, data, {retain:false});
    }
  };
  window.mqtt = {connect() {
    const client = {
      connected:true, handlers:{},
      on(event, handler) { this.handlers[event] = handler; },
      subscribe(topic, options, done) { this.topic = topic; done(null, [{qos:0}]); },
      publish(topic, data) {
        if (topic.startsWith('khu/pcomp/desk-camera/')) window.relaySignal(topic, data);
      },
      end() { this.connected = false; clients.delete(this); }
    };
    clients.add(client);
    queueMicrotask(() => client.handlers.connect?.());
    return client;
  }};
}

module.exports = async function prepareCameraContext(context, base, offline) {
  const local = new URL(base);
  if (!['127.0.0.1','localhost','[::1]'].includes(local.hostname)) {
    if (offline) throw Error('Offline camera tests require a loopback server.');
    return;
  }
  if (offline) {
    await context.routeWebSocket(/.*/, socket => socket.close());
    await context.addInitScript(() => {
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(options) { super({...options, iceServers:[]}); }
      };
    });
    await context.exposeBinding('relaySignal', ({page}, topic, data) => {
      for (const ctx of context.browser().contexts()) for (const target of ctx.pages()) {
        if (target === page || target.isClosed()) continue;
        target.evaluate(([topic,data]) => window.deliverSignal?.(topic,data), [topic,data]).catch(() => {});
      }
    });
  }
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (offline && url.pathname.endsWith('/vendor/mqtt.min.js')) {
      return route.fulfill({contentType:'text/javascript', body:'(' + installSignaling.toString() + ')()'});
    }
    if (url.href.startsWith(pages)) {
      const path = url.href.slice(pages.length);
      const response = await route.fetch({url:new URL(path,local).href, maxRedirects:0});
      return route.fulfill({response});
    }
    if (offline && url.origin !== local.origin) return route.abort();
    return route.continue();
  });
};
