// 앱 없이 쓰는 명령줄: node cli.mjs <폴더> <블로그> <시작일> collect|packet|results|guess|label [JSON 파일. collect는 최근 글 수]
import fs from 'node:fs';
import { Box } from './comments.mjs';

const [folder, blog, since, command, file] = process.argv.slice(2);
const box = new Box({ folder, blog, since, posts: command === 'collect' ? file : undefined });
const input = file && command !== 'collect' ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const run = { collect: () => box.collect(), packet: () => box.packet(), results: () => box.results(), guess: () => box.saveGuesses(input.model, input.items), label: () => box.saveLabels(input.items) }[command];
if (!run) throw new Error('collect, packet, results, guess, label 가운데 하나를 적는다.');
console.log(await run());
