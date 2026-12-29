const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../simulation.js'), 'utf8');

test('opening Sigma only switches the view and never loads objects', () => {
  const handlers = {};
  const start = source.indexOf('  sigmaBtn.addEventListener("click"');
  const code = source.slice(start, source.indexOf('  function showPsiContainer(', start));
  let shown = 0;
  const button = { classList: { add() {}, remove() {} }, addEventListener: (type, handler) => { handlers[type] = handler; } };
  // Any other name used by the handler would throw, including a scene loader.
  new Function('sigmaBtn', 'psiBtn', 'showSigmaContainer', code)(button, button, () => { shown += 1; });
  handlers.click();
  assert.equal(shown, 1);
  assert.doesNotMatch(source, /initializeLocalSeatedPreview/);
});

test('a rendered clip requires a supplied scene configuration; a live run uses what is stored', () => {
  const render = source.slice(source.indexOf('async function runAvaSimulation('));
  const guard = render.indexOf('requireSuppliedSceneConfig(config);');
  assert.ok(guard > 0 && guard < render.indexOf('applyScenePresetObjectsToSigma('));
  const live = source.slice(source.indexOf('async function runLiveRigPreview('), source.indexOf('async function runAvaSimulation('));
  assert.ok(!live.includes('requireSuppliedSceneConfig(config);'));
});
