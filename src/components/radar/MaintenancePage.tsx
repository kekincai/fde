import { useEffect } from 'react';

import { Daiji, SectionLink } from './Paper';

const CHECK_MS = 60_000;

/** Reads at most one row, and its 404 is never cached, so waiting readers cost D1 almost nothing. */
async function databaseIsBack(): Promise<boolean> {
  const response = await fetch('/api/articles/status-check', { cache: 'no-store' });
  return response.status < 500;
}

/** Shown instead of a half-empty paper while the article database refuses reads. Reloads once it answers. */
export default function MaintenancePage() {
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      databaseIsBack().then((back) => { if (back) window.location.reload(); }).catch(() => undefined);
    }, CHECK_MS);
    return () => window.clearInterval(timer);
  }, []);

  return <section className="maintenance" aria-labelledby="maintenance-head">
    <p className="maintenance-name"><Daiji /></p>
    <div className="maintenance-body" role="status">
      <h1 id="maintenance-head" className="hl">ただいまメンテナンス中です</h1>
      <p>記事データベースを一時的に利用できないため、紙面をお届けできません。収録済みの記事は失われていません。</p>
      <p>復旧すると、このページは自動的に紙面へ切り替わります。</p>
    </div>
    <p className="maintenance-actions">
      <button type="button" className="btn btn-kuro" onClick={() => window.location.reload()}>もう一度読み込む</button>
      <SectionLink to="about" className="btn">ＦＤＥとは</SectionLink>
    </p>
  </section>;
}
