import { useState } from 'react';
import HealthChecks from '../components/HealthChecks.jsx';
import { api, stream } from '../api.js';
import { SnapshotRunCard } from './Docs.jsx';

export default function AuditPage() {
  // GUARD(test: gui/src/pages/SnapshotPages.test.jsx::page reads the new snapshot after a run): the page would keep showing the snapshot from before the run
  const [runSeq, setRunSeq] = useState(0);

  return (
    <div>
      <SnapshotRunCard
        title="Run Audit"
        commandLabel="sfdt audit all"
        startStream={() => stream.auditRun()}
        onComplete={() => setRunSeq((n) => n + 1)}
      />
      <HealthChecks
        key={runSeq}
        title="Org Audit"
        subtitle="Diagnose org health — audit trail, licenses, MFA, unused Apex, inactive users, API versions"
        pageKey="audit"
        command="audit all"
        fetcher={api.audit}
      />
    </div>
  );
}
