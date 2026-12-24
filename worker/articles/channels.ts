/** The paper's channels: 実務 (action) is everything that is not research or career reading. */
export type Channel = 'action' | 'research' | 'career';

const RESEARCH_TYPES = "'paper', 'report'";
const CAREER_TYPE = "'career'";
const BACKGROUND_TYPES = ['paper', 'report', 'career'];

/** SQL condition selecting one channel's content types; undefined for an unknown channel. */
export function channelCondition(channel: string, column = 'content_type'): string | undefined {
  if (channel === 'research') return `${column} IN (${RESEARCH_TYPES})`;
  if (channel === 'career') return `${column} = ${CAREER_TYPE}`;
  if (channel === 'action') return `${column} NOT IN (${RESEARCH_TYPES}, ${CAREER_TYPE})`;
  return undefined;
}

/** Research and career reading: never urgent, always P2. */
export function isBackgroundContent(contentType: string): boolean {
  return BACKGROUND_TYPES.includes(contentType);
}
