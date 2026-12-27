import { useState, useEffect } from 'react';
import { api, stream } from '../../api.js';
import StreamRunner from '../../components/StreamRunner.jsx';
import { IconRocket, IconRotateCcw } from '../../Icons.jsx';

// GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::drops a stored job id older than the TTL): an old validation may not describe the org any more
const VALIDATION_TTL_MS = 60 * 60 * 1000;

export default function DeployStep({ manifest, sourceDir, onMarkDone }) {
  const [orgs, setOrgs]             = useState([]);
  const [targetOrg, setTargetOrg]   = useState('');
  const [testLevel, setTestLevel]   = useState('RunLocalTests');
  const [testClasses, setTestClasses] = useState('');
  const [detectedTests, setDetectedTests] = useState([]);
  const [detecting, setDetecting]     = useState(false);
  const [destructiveTiming, setDestructiveTiming] = useState('post');
  const [deploymentMode, setDeploymentMode] = useState('deploy');
  const [tagRelease, setTagRelease]       = useState(false);
  const [createPR, setCreatePR]           = useState(false);
  const [notifySlack, setNotifySlack]     = useState(false);
  const [loadingOrgs, setLoadingOrgs] = useState(true);
  const [isRunning, setIsRunning]   = useState(false);
  const [streamKey, setStreamKey]   = useState(0);
  const [orgError, setOrgError]     = useState(false);
  const [lastDeployStats, setLastDeployStats] = useState(null);
  const [validationJobId, setValidationJobId] = useState(null);
  // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::does not render the banner while): the banner would claim success before the run ends
  const [validationComplete, setValidationComplete] = useState(false);
  const [advisories, setAdvisories] = useState([]);
  // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::G03: says the advisories could not be read instead of showing a clean run): an unread report must not look like one without advisories
  const [advisoriesUnread, setAdvisoriesUnread] = useState(false);

  const updateValidationJobId = (jobId) => {
    setValidationJobId(jobId);
    if (manifest?.relPath) {
      const key = `sfdt_validation_${manifest.relPath}`;
      try {
        if (jobId) {
          const value = {
            validationJobId: jobId,
            targetOrg,
            timestamp: Date.now()
          };
          localStorage.setItem(key, JSON.stringify(value));
        } else {
          localStorage.removeItem(key);
        }
      } catch (e) {
        console.error('Failed to persist validation to localStorage', e);
      }
    }
  };

  // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::ignores a stored job id belonging to a different org and never retargets): the job belongs to the org it was validated against
  useEffect(() => {
    if (!manifest?.relPath) return;
    const key = `sfdt_validation_${manifest.relPath}`;
    try {
      const stored = localStorage.getItem(key);
      if (!stored) {
        setValidationJobId(null);
        return;
      }
      const parsed = JSON.parse(stored);
      const fresh = parsed && Date.now() - parsed.timestamp < VALIDATION_TTL_MS;
      if (!fresh) {
        localStorage.removeItem(key);
        setValidationJobId(null);
        return;
      }
      setValidationJobId(parsed.targetOrg === targetOrg ? parsed.validationJobId : null);
    } catch (e) {
      console.error('Failed to load validation from localStorage', e);
    }
  }, [manifest?.relPath, targetOrg]);

  useEffect(() => {
    let cancelled = false;
    api.orgs()
      .then((d) => {
        if (cancelled) return;
        setOrgs(d.orgs ?? []);
        api.project().then(p => {
          if (!cancelled && p.org) setTargetOrg(p.org);
        }).catch(() => {});
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingOrgs(false); });
    api.deployHistory()
      .then((d) => {
        if (cancelled) return;
        const last = d.history?.[0];
        if (last) setLastDeployStats(last);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (testLevel === 'RunSpecifiedTests' && manifest?.relPath) {
      setDetecting(true);
      api.detectTests(manifest.relPath)
        .then((d) => {
          setDetectedTests(d.tests ?? []);
          if (d.tests?.length > 0 && !testClasses) {
            setTestClasses(d.tests.join(', '));
          }
        })
        .catch(() => {})
        .finally(() => setDetecting(false));
    }
  }, [testLevel, manifest?.relPath, testClasses]);

  const toggleTest = (name) => {
    const list = testClasses.split(',').map(s => s.trim()).filter(Boolean);
    const newList = list.includes(name)
      ? list.filter(t => t !== name)
      : [...list, name];
    setTestClasses(newList.join(', '));
  };

  const runDeployment = () => {
    if (!targetOrg) { setOrgError(true); return; }
    setOrgError(false);
    setValidationComplete(false);
    setIsRunning(true);
    setStreamKey(k => k + 1);
  };

  const cliPreview = [
    'sfdt deploy',
    deploymentMode === 'validate' ? '--dry-run' : '',
    `--target-org ${targetOrg}`,
    `--test-level ${testLevel}`,
    testLevel === 'RunSpecifiedTests' && testClasses
      ? testClasses.split(',').map(s => s.trim()).filter(Boolean).map(t => `--tests ${t}`).join(' ')
      : '',
    manifest ? `--manifest ${manifest.relPath}` : '',
  ].filter(Boolean).join(' ');

  return (
    <div style={{ padding: 20 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>Deploy</h2>
      <p style={{ fontSize: 13, color: 'var(--fg-muted)', marginBottom: 20 }}>
        Configure your deployment settings and execute.
      </p>

      {!isRunning ? (
        <div className="deploy-grid">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card" style={{ padding: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Target Organization</label>
              {loadingOrgs ? (
                <div style={{ fontSize: 12, color: 'var(--fg-subtle)' }}>Loading orgs...</div>
              ) : (
                <select
                  className="input"
                  style={{ width: '100%', fontSize: 13, borderColor: orgError ? 'var(--status-conflict-fg)' : undefined }}
                  value={targetOrg}
                  onChange={(e) => {
                    const newOrg = e.target.value;
                    setTargetOrg(newOrg);
                    if (newOrg) setOrgError(false);
                    // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::looking at another org keeps the validation job of the first): the stored job is still valid for the other org
                    setValidationJobId(null);
                  }}
                >
                  <option value="">Select an org...</option>
                  {orgs.map(o => (
                    <option key={o.alias} value={o.alias}>{o.alias}{o.username ? ` (${o.username})` : ''}</option>
                  ))}
                </select>
              )}
              {orgError && (
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--status-conflict-fg)' }}>
                  A target org is required to execute the deployment.
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <div className="card" style={{ padding: 16 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Deployment Mode</label>
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <button
                    className={`btn btn-sm ${deploymentMode === 'deploy' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setDeploymentMode('deploy')}
                    style={{ flex: 1 }}
                  >
                    Full Deploy
                  </button>
                  <button
                    className={`btn btn-sm ${deploymentMode === 'validate' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setDeploymentMode('validate')}
                    style={{ flex: 1 }}
                  >
                    Validate Only
                  </button>
                </div>

                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Test Level</label>
                <select
                  className="input"
                  style={{ width: '100%', fontSize: 13, marginBottom: testLevel === 'RunSpecifiedTests' ? 10 : 0 }}
                  value={testLevel}
                  onChange={(e) => setTestLevel(e.target.value)}
                >
                  <option value="NoTestRun">NoTestRun (Metadata Only)</option>
                  <option value="RunLocalTests">RunLocalTests (All Local)</option>
                  <option value="RunSpecifiedTests">RunSpecifiedTests (Manual List)</option>
                  <option value="RunAllTestsInOrg">RunAllTestsInOrg (Managed + Local)</option>
                  <option value="RunRelevantTests">RunRelevantTests (Relevant Only — Beta, API 66+)</option>
                </select>

                {testLevel === 'RunSpecifiedTests' && (
                  <div style={{ marginTop: 10 }}>
                    <input
                      className="input"
                      placeholder="TestClass1, TestClass2..."
                      style={{ width: '100%', fontSize: 12, marginBottom: 8 }}
                      value={testClasses}
                      onChange={(e) => setTestClasses(e.target.value)}
                    />

                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--fg-subtle)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                      DETECTED IN MANIFEST {detecting && <div className="live-dot" />}
                    </div>

                    {!detecting && detectedTests.length === 0 && (
                      <div style={{ fontSize: 11, color: 'var(--fg-muted)', fontStyle: 'italic' }}>No test classes found in manifest.</div>
                    )}

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {detectedTests.map(name => {
                        const isActive = testClasses.split(',').map(s => s.trim()).includes(name);
                        return (
                          <button
                            key={name}
                            onClick={() => toggleTest(name)}
                            style={{
                              padding: '2px 8px',
                              borderRadius: 12,
                              fontSize: 10,
                              cursor: 'pointer',
                              background: isActive ? 'var(--brand-500)' : 'var(--bg-muted)',
                              color: isActive ? 'white' : 'var(--fg-muted)',
                              border: 'none',
                              transition: 'all 0.1s'
                            }}
                          >
                            {name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="card" style={{ padding: 16 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Destructive Changes</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="destructiveTiming"
                      checked={destructiveTiming === 'post'}
                      onChange={() => setDestructiveTiming('post')}
                    />
                    Post-Destructive (Deploy then Delete)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="destructiveTiming"
                      checked={destructiveTiming === 'pre'}
                      onChange={() => setDestructiveTiming('pre')}
                    />
                    Pre-Destructive (Delete then Deploy)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="destructiveTiming"
                      checked={destructiveTiming === 'none'}
                      onChange={() => setDestructiveTiming('none')}
                    />
                    Skip Destructive (metadata only)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="destructiveTiming"
                      checked={destructiveTiming === 'only'}
                      onChange={() => setDestructiveTiming('only')}
                    />
                    Destructive Only (no metadata deploy)
                  </label>
                </div>

                <div style={{ marginTop: 20, borderTop: '1px solid var(--border-subtle)', paddingTop: 16 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', marginBottom: 8 }}>
                    <input type="checkbox" className="cbx" checked={tagRelease} onChange={e => setTagRelease(e.target.checked)} />
                    Tag Release (Git)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', marginBottom: 8 }}>
                    <input type="checkbox" className="cbx" checked={createPR} onChange={e => setCreatePR(e.target.checked)} />
                    Create Pull Request
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" className="cbx" checked={notifySlack} onChange={e => setNotifySlack(e.target.checked)} />
                    Notify Slack on completion
                  </label>
                </div>
              </div>
            </div>

            <div style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              padding: '10px 14px',
              background: 'var(--bg-subtle)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 8,
              color: 'var(--fg-muted)',
              position: 'relative'
            }}>
              <div style={{ position: 'absolute', top: -8, left: 12, background: 'var(--bg-surface)', padding: '0 4px', fontSize: 10, fontWeight: 600 }}>CLI PREVIEW</div>
              $ {cliPreview}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className="btn btn-primary btn-lg"
                disabled={!targetOrg}
                onClick={runDeployment}
                style={{ paddingLeft: 40, paddingRight: 40 }}
              >
                <IconRocket size={16} style={{ marginRight: 8 }} />
                Execute {deploymentMode === 'validate' ? 'Validation' : 'Deployment'}
              </button>
            </div>
          </div>

          <div className="metrics-panel" style={{ alignSelf: 'start' }}>
            <div className="panel-hdr">Last Deploy Metrics</div>
            {!lastDeployStats ? (
              <div className="metric-row" style={{ color: 'var(--fg-subtle)', fontStyle: 'italic' }}>
                No deploy history
              </div>
            ) : (
              <>
                <div className="metric-row">
                  <span className="metric-key">Org</span>
                  <span className="metric-val">{lastDeployStats.org ?? '—'}</span>
                </div>
                <div className="metric-row">
                  <span className="metric-key">Status</span>
                  <span className={`metric-val ${lastDeployStats.exitCode === 0 ? 'ok' : 'warn'}`}>
                    {lastDeployStats.exitCode === 0 ? 'Success' : 'Failed'}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-key">Manifest</span>
                  <span className="metric-val" style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {lastDeployStats.manifest ?? '—'}
                  </span>
                </div>
                <div className="metric-row">
                  <span className="metric-key">Date</span>
                  <span className="metric-val">
                    {lastDeployStats.date ? new Date(lastDeployStats.date).toLocaleDateString() : '—'}
                  </span>
                </div>
                {lastDeployStats.coverage != null && (
                  <div className="metric-row">
                    <span className="metric-key">Coverage</span>
                    <span className={`metric-val ${lastDeployStats.coverage >= 75 ? 'ok' : 'warn'}`}>
                      {lastDeployStats.coverage}%
                    </span>
                  </div>
                )}
                {lastDeployStats.testsPassed != null && (
                  <div className="metric-row">
                    <span className="metric-key">Tests Passed</span>
                    <span className="metric-val ok">{lastDeployStats.testsPassed}</span>
                  </div>
                )}
                {lastDeployStats.componentCount != null && (
                  <div className="metric-row">
                    <span className="metric-key">Components</span>
                    <span className="metric-val">{lastDeployStats.componentCount}</span>
                  </div>
                )}
                {lastDeployStats.dryRun && (
                  <div className="metric-row">
                    <span className="metric-key">Mode</span>
                    <span className="metric-val warn">Validate Only</span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {sourceDir
                ? <>Deploying folder <span style={{ color: 'var(--brand-600)' }}>{sourceDir}</span> to <span style={{ color: 'var(--brand-600)' }}>{targetOrg}</span></>
                : <>Deployment in progress to <span style={{ color: 'var(--brand-600)' }}>{targetOrg}</span></>
              }
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setIsRunning(false)}>
              <IconRotateCcw size={11} /> Back to Config
            </button>
          </div>

          <StreamRunner
            key={streamKey}
            autoStart={isRunning}
            label={`${deploymentMode === 'validate' ? 'Validating' : 'Deploying'} to ${targetOrg}`}
            startLabel="Deploy"
            commandHint={`sfdt deploy${deploymentMode === 'validate' ? ' --dry-run' : validationJobId ? ` --quick (job ${validationJobId})` : ''}`}
            streamFn={() => stream.deploy({
              dryRun: deploymentMode === 'validate',
              org: targetOrg,
              manifest: manifest?.relPath,
              sourceDir,
              testLevel,
              testClasses,
              destructiveTiming,
              tagRelease,
              createPR,
              notifySlack,
              ...(deploymentMode === 'deploy' && validationJobId
                ? { validationJobId }
                : {}),
            })}
            onComplete={(content) => {
              setAdvisories(Array.isArray(content?.advisories) ? content.advisories : []);
              setAdvisoriesUnread(content?.advisoriesUnread === true);
              // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::a finished validation stays): moving on after a validation gave a black screen
              if (deploymentMode === 'validate') {
                if (content?.validationJobId) updateValidationJobId(content.validationJobId);
                setValidationComplete(true);
                return;
              }
              // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::a finished deploy forgets the validation job it used): a used validation job must not be offered again
              updateValidationJobId(null);
              setValidationComplete(false);
              onMarkDone();
            }}
            onStatusChange={(streamStatus) => {
              // GUARD(test: gui/src/pages/ReleaseHub/DeployStep.test.jsx::retracts the banner): a new or failed run is not a completed validation
              if (streamStatus !== 'done') {
                setValidationComplete(false);
                setAdvisories([]);
                setAdvisoriesUnread(false);
              }
            }}
          />

          {(advisories.length > 0 || advisoriesUnread) && (
            <div
              role="status"
              aria-label="Salesforce advisories"
              style={{
                marginTop: 12,
                padding: '10px 12px',
                background: 'var(--status-modified-bg)',
                border: '1px solid var(--status-modified-border)',
                borderRadius: 'var(--r-md)',
                color: 'var(--status-modified-fg)',
                fontSize: 12,
              }}
            >
              <strong>Salesforce advisories</strong>
              {advisories.length > 0 ? (
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {advisories.map((a, i) => (
                    <li key={`${a.code}-${i}`}>
                      <code style={{ fontFamily: 'var(--font-mono)' }}>{a.code}</code>: {a.message}
                    </li>
                  ))}
                </ul>
              ) : (
                <div style={{ marginTop: 6 }}>
                  Could not be read from <code style={{ fontFamily: 'var(--font-mono)' }}>sf project deploy report</code> for this run.
                </div>
              )}
            </div>
          )}

          {deploymentMode === 'validate' && validationComplete && (
            <div
              style={{
                marginTop: 12,
                padding: '10px 12px',
                background: 'var(--status-identical-bg)',
                border: '1px solid var(--status-identical-border)',
                borderRadius: 'var(--r-md)',
                color: 'var(--status-identical-fg)',
                fontSize: 12,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <span>
                Validation completed against <strong>{targetOrg}</strong>.
                {validationJobId ? (
                  <>
                    {' '}Quick Deploy will reuse validation job{' '}
                    <code style={{ fontFamily: 'var(--font-mono)' }}>{validationJobId}</code>
                    {' '}— Salesforce skips the test re-run.
                  </>
                ) : (
                  <>
                    {' '}Job ID wasn’t captured; Quick Deploy will re-run the deploy
                    end-to-end (tests will run again).
                  </>
                )}
              </span>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setDeploymentMode('deploy');
                  setValidationComplete(false);
                  setStreamKey((k) => k + 1);
                }}
              >
                <IconRocket size={11} /> Quick Deploy
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
