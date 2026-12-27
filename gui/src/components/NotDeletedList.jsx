/**
 * The removed components a manifest build kept out of the destructive manifest
 * because the source may still hold them: one line each, with the reason the
 * server gave. Renders nothing when there is none.
 */
export default function NotDeletedList({ notDeleted }) {
  if (!Array.isArray(notDeleted) || notDeleted.length === 0) return null;
  return (
    <div className="alert alert-warning mt-3" style={{ display: 'block', fontSize: 'var(--fs-xs)' }}>
      <div>{notDeleted.length} removed component(s) not listed as deleted, because the source may still hold them:</div>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {notDeleted.map((d) => (
          <li key={`${d.type}:${d.member}`} style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>
            {`${d.type}:${d.member}: ${d.reason}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
