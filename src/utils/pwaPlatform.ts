export type InstallGuidePlatform = 'ios' | 'android' | 'desktop-chrome' | 'desktop-other' | 'iframe';

export interface InstallPlatformInfo {
  isIOS: boolean;
  isAndroid: boolean;
  isChromium: boolean;
  isInIframe: boolean;
  guidePlatform: InstallGuidePlatform;
}

/**
 * Pure platform classifier used to tailor PWA installation instructions
 * when Chromium's native `beforeinstallprompt` dialog is not currently available.
 */
export function detectInstallPlatform(
  userAgent: string,
  options: { isInIframe?: boolean; maxTouchPoints?: number } = {}
): InstallPlatformInfo {
  const ua = (userAgent || '').toLowerCase();
  const isInIframe = Boolean(options.isInIframe);
  const maxTouchPoints = options.maxTouchPoints ?? 0;

  // Detect iPhone/iPod/iPad including iPadOS 13+ reporting Macintosh with touch points
  const isIOS =
    /iphone|ipad|ipod/.test(ua) || (ua.includes('macintosh') && maxTouchPoints > 1);
  const isAndroid = !isIOS && ua.includes('android');
  const isChromium =
    !isIOS &&
    (ua.includes('chrome/') ||
      ua.includes('chromium/') ||
      ua.includes('edg/') ||
      ua.includes('edga/') ||
      ua.includes('opr/') ||
      ua.includes('samsungbrowser/'));

  let guidePlatform: InstallGuidePlatform;
  if (isInIframe) {
    guidePlatform = 'iframe';
  } else if (isIOS) {
    guidePlatform = 'ios';
  } else if (isAndroid) {
    guidePlatform = 'android';
  } else if (isChromium) {
    guidePlatform = 'desktop-chrome';
  } else {
    guidePlatform = 'desktop-other';
  }

  return {
    isIOS,
    isAndroid,
    isChromium,
    isInIframe,
    guidePlatform,
  };
}
