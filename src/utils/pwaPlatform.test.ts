import test from 'node:test';
import assert from 'node:assert/strict';
import { detectInstallPlatform } from './pwaPlatform';

test('detectInstallPlatform identifies Android Chrome, desktop Chrome, iOS, iPadOS, and iframe contexts', () => {
  const androidChrome = detectInstallPlatform(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
  );
  assert.equal(androidChrome.isAndroid, true);
  assert.equal(androidChrome.isIOS, false);
  assert.equal(androidChrome.isChromium, true);
  assert.equal(androidChrome.guidePlatform, 'android');

  const desktopChrome = detectInstallPlatform(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  );
  assert.equal(desktopChrome.isChromium, true);
  assert.equal(desktopChrome.guidePlatform, 'desktop-chrome');

  const iosSafari = detectInstallPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
  );
  assert.equal(iosSafari.isIOS, true);
  assert.equal(iosSafari.guidePlatform, 'ios');

  const ipadDesktopUa = detectInstallPlatform(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    { maxTouchPoints: 5 }
  );
  assert.equal(ipadDesktopUa.isIOS, true);
  assert.equal(ipadDesktopUa.guidePlatform, 'ios');

  const embedded = detectInstallPlatform(
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    { isInIframe: true }
  );
  assert.equal(embedded.isInIframe, true);
  assert.equal(embedded.guidePlatform, 'iframe');
});

test('detectInstallPlatform falls back to desktop-other for Firefox desktop', () => {
  const firefox = detectInstallPlatform(
    'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0'
  );
  assert.equal(firefox.isChromium, false);
  assert.equal(firefox.guidePlatform, 'desktop-other');
});
