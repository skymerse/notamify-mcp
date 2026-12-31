// Catches what the runner lets through. The runner exits 0 for a skipped test,
// a flaky test and a test that asserts nothing.
//
//   node gate.mjs source tests                      reads the test files
//   node gate.mjs report .e2e/api/report.json --min 6   reads a finished run
//   node gate.mjs recordings .e2e/cache             no recording by a stand-in
//
// Exit 0 clean, 1 problems found, 2 wrong usage or unreadable input.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [mode, ...rest] = process.argv.slice(2);
const problems = [];

if (mode === 'source' && rest.length > 0) await source(rest);
else if (mode === 'report' && rest.length > 0) report(rest);
else if (mode === 'recordings' && rest.length === 1) recordings(rest[0]);
else usage('usage: gate.mjs source <dir...> | recordings <dir> | report <report.json...> --min <n>');

for (const problem of problems) console.error(`gate: ${problem}`);
if (problems.length > 0) process.exit(1);

function usage(message) {
  console.error(`gate: ${message}`);
  process.exit(2);
}

function report(args) {
  const at = args.indexOf('--min');
  const min = at === -1 ? NaN : Number(args[at + 1]);
  if (!Number.isInteger(min) || min < 1) usage('report needs --min <n>: how many tests must have run');
  const files = args.filter((_, index) => at === -1 || (index !== at && index !== at + 1));
  let passed = 0;
  let live = 0;
  let replayed = 0;
  for (const file of files) {
    if (!existsSync(file)) { problems.push(`${file}: no report. The run stopped before it could write one`); continue; }
    const { run } = JSON.parse(readFileSync(file, 'utf8'));
    if (run.status !== 'passed' || run.exitCode !== 0) problems.push(`${file}: the run is ${run.status}, exit code ${run.exitCode}`);
    for (const result of run.results) {
      if (!result.selected) continue;
      const name = `${result.file} > ${result.titlePath.join(' > ')}`;
      if (result.status !== 'passed') problems.push(`${name}: ${result.status}${result.skip?.reason ? ` (${result.skip.reason})` : ''}`);
      // A setup test runs on every shard, so a merged report lists one attempt per shard.
      else if (result.attempts.some((attempt) => attempt.status !== 'passed')) problems.push(`${name}: passed only after a failed attempt`);
      else if (result.kind !== 'setup') passed += 1;
      for (const step of result.attempts.flatMap((attempt) => attempt.steps)) {
        if (step.kind !== 'agent') continue;
        if ((step.metrics?.modelCalls ?? 0) > 0) live += 1; else replayed += 1;
      }
    }
  }
  if (passed < min) problems.push(`${passed} tests passed, at least ${min} must`);
  console.log(`gate: ${passed} tests passed; agent steps: ${replayed} replayed with no model call, ${live} live`);
}

// A recording has to come from a real model. One made by a scripted stand-in
// is a hand-written script posing as an agent's work.
function recordings(dir) {
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
  for (const name of files) {
    const by = JSON.parse(readFileSync(join(dir, name), 'utf8')).payload?.recordedBy;
    if (!by?.provider || by.provider.startsWith('fake')) problems.push(`${name}: recorded by ${by?.provider ?? 'nobody'}, not by a real model`);
  }
  console.log(`gate: ${files.length} recordings`);
}

async function source(dirs) {
  const { default: ts } = await import('typescript');
  const files = dirs.flatMap((dir) => {
    if (!existsSync(dir)) usage(`${dir} does not exist`);
    return statSync(dir).isFile() ? [dir] : readdirSync(dir, { recursive: true }).map((name) => join(dir, name)).filter((name) => /\.[cm]?tsx?$/.test(name));
  });
  const BANNED = new Set(['skip', 'skipIf', 'runIf', 'only', 'todo', 'fixme', 'fail']);
  const SLEEPS = /^(setTimeout|sleep|delay|wait|waitForTimeout|pause)$/;
  let tests = 0;

  for (const file of files) {
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const say = (node, text) => problems.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${text}`);
    const isTestApi = (node) => /^(test|it|describe|suite)\b/.test(node.getText());
    const callName = (call) => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText());

    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) && BANNED.has(node.name.text) && isTestApi(node.expression)) say(node, `${node.getText()} is not allowed. Fix the test or delete it`);
      if (ts.isCallExpression(node)) {
        const name = callName(node);
        if (SLEEPS.test(name)) say(node, `fixed sleep ${name}(). Wait for the thing itself: a locator assertion, expect.poll or waitForURL`);
        if (isTestApi(node.expression)) {
          for (const option of node.arguments.filter(ts.isObjectLiteralExpression).flatMap((object) => object.properties)) {
            const key = option.name?.getText();
            if (BANNED.has(key) || key === 'retries') say(option, `the option "${key}" is not allowed`);
          }
        }
        if (name === 'expect' || node.expression.getText() === 'expect.soft') checkExpect(node, say);
        if (isTest(node)) {
          tests += 1;
          const body = node.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
          if (body) checkTest(node, body, say);
          else say(node, 'the gate cannot read this test. Write its function in the call');
        }
      }
      ts.forEachChild(node, visit);
    };

    // test(title, [options], fn), test.each(...)(title, fn), test.for(...)(title, fn), whatever the title
    // is made of. The test.each(...) in front only names the cases.
    const isTest = (call) => /^(test|it)(\.(each|for)\b[\s\S]*)?$/.test(call.expression.getText()) && !(ts.isCallExpression(call.parent) && call.parent.expression === call);

    const checkExpect = (call, tell) => {
      const [value] = call.arguments;
      let top = call.parent;
      if (!ts.isPropertyAccessExpression(top)) return tell(call, 'expect() without a matcher checks nothing');
      while (ts.isPropertyAccessExpression(top)) top = top.parent;
      if (!ts.isCallExpression(top)) return tell(call, 'the matcher is never called');
      if (value && isLiteral(value)) return tell(call, 'expect() on a literal cannot fail');
      if (value && top.arguments[0]?.getText() === value.getText()) return tell(call, 'compares a value with itself');
    };
    const isLiteral = (node) => ts.isLiteralExpression(node) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind);

    // At least one exact check has to run every time: not only inside an if, a
    // catch, a loop or a callback, where it may never be reached.
    const checkTest = (call, body, tell) => {
      let always = false;
      let anywhere = false;
      let judged = false;
      const walk = (node, sure) => {
        if (ts.isCallExpression(node)) {
          const text = node.expression.getText();
          if (text === 'expect' || text === 'expect.poll' || text === 'expect.soft') { anywhere = true; always ||= sure; }
          if (text === 'agent.assert') judged = true;
        }
        ts.forEachChild(node, (child) => {
          const nested = ts.isFunctionLike(child) && !(ts.isCallExpression(node) && /^test\.step$/.test(node.expression.getText()));
          const maybe = ts.isCatchClause(child) || ts.isIterationStatement(child, false) || (ts.isIfStatement(node) && child !== node.expression) || (ts.isConditionalExpression(node) && child !== node.condition)
            || (ts.isBinaryExpression(node) && child === node.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind));
          walk(child, sure && !nested && !maybe);
        });
      };
      walk(body.body, true);
      if (always) return;
      if (anywhere) tell(call, 'every expect() is inside an if, catch, loop or callback, so it may never run');
      else tell(call, judged ? 'only agent.assert checks the result. Add an exact expect()' : 'the test has no expect()');
    };

    visit(tree);
  }
  if (tests === 0) problems.push(`no tests found in ${dirs.join(', ')}`);
  console.log(`gate: read ${tests} tests in ${files.length} files`);
}
