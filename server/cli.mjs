// 앱 확장 없이 쓰는 명령줄: node cli.mjs <폴더> <블로그> <시작일 또는 ""> check|collect|packet|results|guess|label [값]
// check와 collect의 값은 최근 글 수, guess와 label의 값은 JSON 파일이다
import fs from 'node:fs';
import { Box } from './comments.mjs';

const [folder, blog, since, command, value] = process.argv.slice(2);
const posts = ['check', 'collect'].includes(command) ? value : undefined;
const box = new Box({ folder, blog, since, posts });
const read = () => JSON.parse(fs.readFileSync(value, 'utf8'));
const run = {
  check: async () => {
    const c = await box.collect();
    return `범위: ${c.since}부터, ${c.posts ? `최근 글 ${c.posts}편` : '모든 글'}. 이 기간의 방문자 댓글 ${c.target}개.${c.left ? ` 글 ${c.left}편이 남았다. 같은 명령을 다시 실행한다.` : ''}${c.failed.length ? ` 읽지 못한 글: ${c.failed.slice(0, 10).join(', ')}` : ''}\n\n${await box.packet()}`;
  },
  collect: () => box.collect(),
  packet: () => box.packet(),
  results: () => box.results(),
  guess: () => { const input = read(); return box.saveGuesses(input.model, input.items); },
  label: () => box.saveLabels(read().items),
}[command];
if (!run) throw new Error('check, collect, packet, results, guess, label 가운데 하나를 적는다.');
console.log(await run());
