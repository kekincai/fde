/** Public identity of the site, shared by the paper, metadata and print names. */
export const SITE_NAME = 'ＦＤＥレーダー';
/** The same name in Latin letters: email senders and subjects, and the passkey prompt of the reader's device. */
export const SITE_NAME_LATIN = 'FDE Radar';
/** The front page's title in the browser tab and in search results. */
export const SITE_TITLE = `${SITE_NAME} — AI導入の一次情報を集約`;
/** The title of any other page: 「二十四の問い — ＦＤＥレーダー」. */
export const pageTitle = (page: string) => `${page} — ${SITE_NAME}`;
export const SITE_HOST = 'fde.kejincai.dev';
export const SITE_URL = `https://${SITE_HOST}`;
export const REPO_URL = 'https://github.com/kekincai/fde';
