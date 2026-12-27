import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Box, articleText, blogAddress, when } from '../server/comments.mjs';
import { EXAMPLES } from '../server/examples.mjs';
import { nextJob, openScreen } from '../server/screen.mjs';

const now = new Date('2026-12-27T01:00:00Z'); // 한국 10시
const who = (name, role = 'user') => ({ name, role, homepage: `https://${name}.tistory.com` });
const item = (id, content, written, extra = {}) => ({ id, content, written, isSecret: false, children: [], writer: who('방문자'), ...extra });
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-'));

// 가짜 블로그: 글 두 편, 3번 글의 댓글은 두 쪽
function fake(t, calls = []) {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return real(url, options);
    calls.push(url);
    const body = {
      'https://b.tistory.com/sitemap.xml': '<loc>https://b.tistory.com/3</loc><loc>https://b.tistory.com/entry/%EA%B8%80</loc><loc>https://b.tistory.com/category</loc>',
      'https://b.tistory.com/entry/%EA%B8%80': '{"entryId":7,',
      'https://b.tistory.com/3': '<meta property="og:title" content="제목 &amp; 하나"><div class="contents_style"><p>본문</p></div><div class="container_postbtn">버튼</div>',
      'https://b.tistory.com/m/api/7/comment': { items: [], isLast: true, nextId: 0 },
      'https://b.tistory.com/m/api/3/comment': { items: [
        item(12, '새 댓글\t탭과\n줄바꿈', '2026. 12. 26. 10:00', { children: [item(13, '답글', '2026. 12. 26. 11:00', { writer: who('주인', 'owner') })] }),
        item(11, '비밀', '2026. 12. 25. 10:00', { isSecret: true }), item(9, '비밀댓글입니다.', '2026. 12. 25. 09:00')], isLast: false, nextId: 10 },
      'https://b.tistory.com/m/api/3/comment?startId=10': { items: [item(5, '아주 오래전에 사람이 남긴 댓글입니다. 말투를 견줄 때 참고로 쓰려고 마흔 자를 넘겼습니다.', '2021. 5. 6. 01:35')], isLast: true, nextId: 4 },
    }[url];
    if (!body) return new Response('', { status: 404 });
    return new Response(typeof body === 'string' ? body : JSON.stringify({ data: body }));
  };
}

test('주소와 날짜', () => {
  for (const s of ['b', 'b.tistory.com', ' https://b.tistory.com/12?x=1 ', 'http://b.tistory.com']) assert.equal(blogAddress(s), 'https://b.tistory.com');
  assert.equal(when('2021. 5. 7. 12:15'), '2021-05-07 12:15');
  assert.equal(when('8시간 전', now), '2026-12-27 02:00');
  assert.equal(when('3일 전', now), '2026-12-24 10:00');
  assert.throws(() => when('어제쯤', now));
});

test('본문에서 글만 남긴다', () => {
  assert.deepEqual(articleText('<meta property="og:title" content="가 &quot;나&quot;"><div class="x contents_style"><script>1</script><p>하나</p>\n<p>둘&#33;&middot;</p></div><div class="container_postbtn">공유'), { title: '가 "나"', date: '', text: '하나\n둘!·' });
});

test('모으기: 여러 쪽, 문자 주소, 비밀 댓글 제외, 시작일보다 오래된 쪽은 읽지 않음', async (t) => {
  const calls = [];
  fake(t, calls);
  const dir = folder();
  const box = new Box({ folder: dir, blog: 'b', since: '2026-12-20' });
  const c = await box.collect();
  assert.deepEqual([c.read, c.added, c.visitors, c.target, c.beforeLLM, c.left, c.failed.length], [2, 3, 2, 1, 1, 0, 0]);
  assert.equal(box.comments().get(13).parent, 12);
  calls.length = 0;
  assert.equal((await box.collect()).added, 0);
  assert.equal(calls.length, 3); // 글 목록과 글마다 첫 쪽만
  calls.length = 0; // 시작일을 앞당기면 아는 댓글에서 멈추지 않는다
  assert.equal((await new Box({ folder: dir, blog: 'b', since: '2021-01-01' }).collect()).target, 2);
  assert.ok(calls.some((u) => u.endsWith('startId=10')));
});

test('정한 수의 최근 글만 읽는다', async (t) => {
  const calls = [];
  fake(t, calls);
  const dir = folder();
  const read = async (posts) => { calls.length = 0; return (await new Box({ folder: dir, blog: 'b', since: '2026-12-20', posts }).collect()).read; };
  assert.equal(await read(1), 1);
  assert.ok(!calls.some((u) => u.includes('/7/') || u.includes('entry/')));
  assert.deepEqual([await read('0'), await read('')], [2, 2]);
  for (const posts of [-1, '많이', 1.5]) assert.throws(() => new Box({ folder: dir, blog: 'b', posts }), /최근 글 수/);
});

test('시간이 모자라면 남은 글을 다음에 읽는다', async (t) => {
  fake(t);
  const box = new Box({ folder: folder(), blog: 'b', since: '2026-12-20' });
  assert.equal((await box.collect({ seconds: -1 })).left, 2);
  const c = await box.collect();
  assert.deepEqual([c.left, c.added], [0, 3]);
});

test('묶음, 추정, 판정, 결과', async (t) => {
  fake(t);
  const box = new Box({ folder: folder(), blog: 'b', since: '2026-12-20' });
  await box.collect();
  const p = await box.packet();
  assert.match(p, /제목 & 하나\n본문/);
  assert.match(p, /<댓글 id=12/);
  assert.doesNotMatch(p, /비밀|<댓글 id=13/);
  assert.throws(() => box.saveGuesses('m', [{ id: 13, score: 90, why: '' }]), /13/); // 글쓴이의 댓글
  assert.throws(() => box.saveGuesses('m', [{ id: 12, score: 101, why: '' }]));
  box.saveGuesses('m', [{ id: 12, score: 80, why: '본문을\t요약\n했다' }]);
  assert.match(await box.packet(), /새로 볼 댓글이 없다/);
  assert.match(box.results(), /1\. 80 · id=12/);
  assert.throws(() => box.saveLabels([{ id: 12, verdict: 'ai', sure: '확실', why: '' }]));
  box.saveLabels([{ id: 12, verdict: 'AI', sure: '짐작', why: '' }]);
  box.saveLabels([{ id: 12, verdict: '사람', sure: '확실', why: '아는 분' }]); // 고친 판정이 이긴다
  assert.match(box.results(), /확실: 1개 중 0개 일치, 사람을 AI로 본 것 1개/);
  assert.equal(box.guesses().get(12).why, '본문을 요약 했다');
});

test('틀린 사례와 같은 사람의 판정을 다음 묶음에 보여 준다', async () => {
  const box = new Box({ folder: folder(), blog: 'b', since: '2026-12-20' });
  const row = (id, home, text) => JSON.stringify({ id, post: 3, parent: null, written: '2026-12-26 10:00', owner: false, name: home, home, text }) + '\n';
  box.write('comments.jsonl', row(1, 'https://a', '맞힌 댓글') + row(2, 'https://b', '틀린 댓글') + row(3, 'https://b', '새 댓글') + row(4, 'http://', '남의 댓글') + row(5, 'http://', '비회원의 새 댓글'));
  fs.mkdirSync(box.file('cache')); box.write('cache/3.json', JSON.stringify({ title: '글', text: '본문' }));
  box.saveGuesses('m', [{ id: 1, score: 90, why: '' }, { id: 2, score: 40, why: '' }, { id: 4, score: 10, why: '' }]);
  box.saveLabels([{ id: 1, verdict: 'AI', sure: '확실', why: '' }, { id: 2, verdict: 'AI', sure: '짐작', why: '' }]);
  const p = await box.packet();
  assert.ok(p.indexOf('틀린 댓글') < p.indexOf('맞힌 댓글'));
  assert.match(p, /AI\(짐작\) · AI는 40점으로 틀림/);
  assert.match(p, /- https:\/\/b · 글 3 · 2026-12-26 10:00 · 사용자 판정 AI\(짐작\) · 틀린 댓글/);
  assert.doesNotMatch(p, /남의 댓글/);
});

test('도구에 든 사례는 사용자의 판정이 쌓이면 빠진다', async () => {
  for (const e of EXAMPLES) {
    assert.ok(['AI', '사람'].includes(e.verdict) && ['확실', '짐작'].includes(e.sure) && e.post && e.why && e.text);
    assert.doesNotMatch(Object.values(e).join(' '), /https?:|\.com|@|\t|\n/);
  }
  const box = new Box({ folder: folder(), blog: 'b', since: '2026-12-20' });
  const ids = Array.from({ length: 31 }, (_, i) => i + 1);
  box.write('comments.jsonl', ids.map((id) => JSON.stringify({ id, post: 3, parent: null, written: '2026-12-26 10:00', owner: false, name: 'a', home: '', text: `댓글 ${id}` }) + '\n').join(''));
  fs.mkdirSync(box.file('cache')); box.write('cache/3.json', JSON.stringify({ title: '글', text: '본문' }));
  const shown = async (v) => { const p = await box.packet(); return EXAMPLES.filter((e) => e.verdict === v && p.includes(e.text)).length; };
  const all = (v) => EXAMPLES.filter((e) => e.verdict === v).length;
  assert.deepEqual([await shown('AI'), await shown('사람')], [all('AI'), all('사람')]);
  box.saveLabels(ids.slice(0, 15).map((id) => ({ id, verdict: 'AI', sure: '확실', why: '' })));
  assert.deepEqual([await shown('AI'), await shown('사람')], [0, all('사람')]);
  box.saveLabels(ids.slice(15, 30).map((id) => ({ id, verdict: '사람', sure: '확실', why: '' })));
  assert.doesNotMatch(await box.packet(), /도구에 든 사례\. 다른/);
});

test('MCP 서버: 시작, 목록, 오류를 말로 돌려줌', async () => {
  const p = spawn(process.execPath, [new URL('../server/index.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')].map(decodeURIComponent), { env: { ...process.env, BLOG: 'b', SINCE: '${user_config.since}', POSTS: '${user_config.posts}', DATA_FOLDER: folder() } });
  const got = {}; let buf = '';
  const done = new Promise((ok) => p.stdout.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); for (const x of l) { const m = JSON.parse(x); got[m.id] = m; } if (Object.keys(got).length === 5) ok(); }));
  const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'show_results' } });
  send({ id: 4, method: 'tools/call', params: { name: 'save_labels', arguments: { items: [{ id: 1, verdict: 'AI', sure: '확실', why: '' }] } } });
  send({ id: 5, method: 'nope' });
  await done; p.kill();
  assert.equal(got[1].result.protocolVersion, '2025-06-18');
  assert.equal(got[2].result.tools.length, 6);
  assert.match(got[3].result.content[0].text, /아직 견줄 판정이 없다/);
  assert.equal(got[4].result.isError, true);
  assert.equal(got[5].error.code, -32601);
});

test('설정이 없는 앱에서도 화면에 적은 블로그에 저장하고, 버전이 모두 같다', async (t) => {
  const home = folder(), dir = path.join(home, 'Documents', '티스토리 댓글 판별');
  fs.mkdirSync(path.join(dir, 'b.tistory.com'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'screen.json'), JSON.stringify({ last: { blog: 'b.tistory.com' } }));
  fs.writeFileSync(path.join(dir, 'b.tistory.com', 'comments.jsonl'), JSON.stringify({ id: 1, post: 3, parent: null, written: '2026-12-26 10:00', owner: false, name: 'a', home: '', text: '댓글' }) + '\n');
  const root = path.join(import.meta.dirname, '..'), codex = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin/plugin.json')));
  const { command, args, cwd } = JSON.parse(fs.readFileSync(path.join(root, codex.mcpServers))).mcpServers[codex.name];
  const env = { ...process.env, HOME: home, USERPROFILE: home }; for (const k of ['BLOG', 'SINCE', 'POSTS', 'DATA_FOLDER']) delete env[k];
  const p = spawn(command, args, { cwd: path.join(root, cwd), env }); t.after(() => p.kill());
  const got = new Promise((ok) => { let s = ''; p.stdout.on('data', (d) => { s += d; if (s.includes('\n')) ok(JSON.parse(s)); }); });
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_guesses', arguments: { model: 'm', items: [{ id: 1, score: 70, why: '요약' }] } } }) + '\n');
  assert.ok(!(await got).result.isError);
  assert.match(fs.readFileSync(path.join(dir, 'b.tistory.com', 'guesses.tsv'), 'utf8'), /요약/);
  const versions = ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json', 'manifest.json'].map((f) => JSON.parse(fs.readFileSync(path.join(root, f))).version);
  assert.equal(new Set(versions).size, 1);
  assert.match(fs.readFileSync(path.join(root, 'server/index.mjs'), 'utf8'), new RegExp(`VERSION = '${versions[0]}'`));
});

test('화면: 조사 → AI가 저장 → 결과 → 판정, 휴지통은 켰을 때만', async (t) => {
  fake(t);
  for (const trash of [false, true]) {
    const dir = folder();
    const { url, close } = await openScreen({ folder: dir, trash });
    t.after(close);
    const post = async (name, body) => { const r = await fetch(url + name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const state = async () => (await fetch(url + 'state')).json();
    assert.match(await (await fetch(url)).text(), /조사하기/);
    assert.equal((await fetch(new URL('/', url))).status, 404); // 열쇠를 모르면 열리지 않는다
    assert.equal((await post('start', { blog: 'b', since: '어제' }))[0], 400);
    await post('start', { blog: 'b', since: '2026-12-20', posts: 60 });
    assert.match(await nextJob(dir), /<댓글 id=12/);
    assert.equal((await state()).phase, 'judge');
    assert.match(await nextJob(dir), /<댓글 id=12/); // 저장하지 않았으면 다시 준다
    new Box({ folder: dir, blog: 'b', since: '2026-12-20' }).saveGuesses('m', [{ id: 12, score: 80, why: '요약' }]);
    const s = await state();
    assert.deepEqual([s.phase, s.left, s.rows[0].score, s.rows[0].title], ['result', 0, 80, '제목 & 하나']);
    assert.equal((await post('label', { id: 12, verdict: '사람' }))[1].rows[0].verdict, '사람');
    const [code] = await post('trash', { ids: [12] });
    assert.equal(code, trash ? 200 : 400);
    assert.equal((await post('trash', { ids: [13] }))[0], 400); // 글쓴이의 댓글
    if (trash) assert.match(await nextJob(dir), /아직 옮기지 않았다[^]*ids: \[12\]/);
    close();
    assert.match(await nextJob(dir), /화면이 닫혔다/);
  }
});
