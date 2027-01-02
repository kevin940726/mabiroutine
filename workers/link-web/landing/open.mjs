/** A browser window as the pictures for /link are taken in: dark, in Taiwan, sharp, and without movement. */
export const open = (browser, width, height) =>
  browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: "dark",
    timezoneId: "Asia/Taipei",
    locale: "zh-TW",
    reducedMotion: "reduce",
  });
