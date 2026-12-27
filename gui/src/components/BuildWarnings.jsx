export default function BuildWarnings({ warnings }) {
  if (!Array.isArray(warnings) || warnings.length === 0) return null;
  return (
    <div className="alert alert-warning mt-3" style={{ display: 'block', fontSize: 'var(--fs-xs)' }}>
      {warnings.map((warning) => (
        <div key={warning} style={{ overflowWrap: 'anywhere' }}>{warning}</div>
      ))}
    </div>
  );
}
