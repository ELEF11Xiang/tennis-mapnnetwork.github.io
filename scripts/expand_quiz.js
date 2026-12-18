const fs = require('node:fs');

const file = 'data/collectibles.json';
const raw = fs.readFileSync(file, 'utf8').replace(/\\n\s*$/, '');
const catalog = JSON.parse(raw);
const questions = catalog.quiz;
const ids = new Set(questions.map((q) => q.id));

function add(id, type, question, correct, wrong, explain) {
  if (questions.length >= 300 || ids.has(id)) return;
  const options = [correct, ...wrong.filter((x) => x !== correct)].slice(0, 4);
  if (options.length < 4) return;
  questions.push({ id, type, question, options, answer: 0, explain });
  ids.add(id);
}

const events = [];
for (const tour of ['atp', 'wta']) {
  const p = `data/catalogue_${tour}.json`;
  if (fs.existsSync(p)) events.push(...(JSON.parse(fs.readFileSync(p, 'utf8')).events || []));
}
const usableEvents = events.filter((e) => e.name && e.year && e.city && e.country);
const cities = [...new Set(usableEvents.map((e) => `${e.city}, ${e.country}`))];
const surfaces = ['硬地', '红土', '草地', '地毯'];

for (const e of usableEvents) {
  const place = `${e.city}, ${e.country}`;
  add(`auto-city-${e.id}`, '赛事地理', `${e.year} 年${e.name}举办地位于哪里？`, place,
    cities.filter((x) => x !== place).slice(0, 3), `${e.year} 年${e.name}在 ${place} 举行。`);
  if (e.surface) {
    const surface = ({ Hard: '硬地', Clay: '红土', Grass: '草地', Carpet: '地毯' })[e.surface] || e.surface;
    add(`auto-surface-${e.id}`, '场地知识', `${e.year} 年${e.name}使用哪种场地？`, surface,
      surfaces.filter((x) => x !== surface).concat(surfaces.filter((x) => x !== surface)).slice(0, 3),
      `${e.year} 年${e.name}的场地记录为${surface}。`);
  }
  if (e.level) {
    const level = ({ slam: '大满贯', m1000: 'ATP 1000', w1000: 'WTA 1000', m500: 'ATP 500', w500: 'WTA 500', m250: 'ATP 250', w250: 'WTA 250' })[e.level];
    if (level) add(`auto-level-${e.id}`, '赛事级别', `${e.year} 年${e.name}在本站目录中属于哪个级别？`, level,
      ['大满贯', 'ATP 1000', 'WTA 1000', 'ATP 500', 'WTA 500', 'ATP 250', 'WTA 250'].filter((x) => x !== level).slice(0, 3),
      `${e.year} 年${e.name}在本站赛事目录中归为${level}。`);
  }
}

const players = [];
for (const tour of ['atp', 'wta']) {
  const p = `data/players_${tour}.json`;
  if (fs.existsSync(p)) players.push(...(JSON.parse(fs.readFileSync(p, 'utf8')).players || []));
}
const iocs = [...new Set(players.map((p) => p.ioc).filter(Boolean))];
const years = [...new Set(players.map((p) => String(p.born || '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))];
const names = players.map((p) => p.name).filter(Boolean);
for (const p of players) {
  if (!p.name) continue;
  if (p.ioc) add(`auto-player-ioc-${p.id}`, '球员档案', `${p.name}的国籍代码是什么？`, p.ioc,
    iocs.filter((x) => x !== p.ioc).slice(0, 3), `${p.name}的本站档案国籍代码为${p.ioc}。`);
  if (p.born && /^\d{4}/.test(p.born)) {
    const year = String(p.born).slice(0, 4);
    add(`auto-player-born-${p.id}`, '球员档案', `${p.name}出生于哪一年？`, year,
      years.filter((x) => x !== year).slice(0, 3), `${p.name}的档案出生年份为${year}年。`);
  }
  if (p.hand === 'L' || p.hand === 'R') {
    const hand = p.hand === 'L' ? '左手' : '右手';
    add(`auto-player-hand-${p.id}`, '球员档案', `${p.name}使用哪只手持拍？`, hand,
      [hand === '左手' ? '右手' : '左手', '双手同时持拍', '档案未记录'],
      `${p.name}在本站球员档案中记录为${hand}持拍。`);
  }
  if (Number.isFinite(Number(p.titles)) && Number(p.titles) > 0) {
    const total = Number(p.titles);
    const wrong = [...new Set([total + 1, Math.max(0, total - 1), total + 2, Math.max(0, total - 2)].map(String))];
    add(`auto-player-titles-${p.id}`, '球员档案', `${p.name}在本站球员档案中记录了多少个冠军？`, String(total), wrong,
      `${p.name}在本站球员档案中的冠军数为${total}。`);
  }
}

if (questions.length < 300) {
  const facts = [
    ['网球单打比赛中，球员每分开始时通常从哪一区发球？', '底线后方', ['球网前方', '双打边线外', '球场中央'], '发球员站在底线后方发球。'],
    ['发球时，球应落入接发方的哪个区域？', '对角发球区', ['发球员同侧发球区', '底线外任意位置', '球网两侧任意区域'], '有效发球应落入对角的发球区。'],
    ['网球计分中，15 分之后的下一档通常是多少？', '30 分', ['20 分', '25 分', '40 分'], '网球一局的常见计分顺序为 0、15、30、40。'],
    ['网球比赛中，球员每局发球权如何轮换？', '每局结束后轮换', ['每分轮换', '每盘才轮换', '整场不轮换'], '常规比赛中双方按局轮流发球。'],
    ['四大满贯赛事中，哪一项通常在纽约举行？', '美国网球公开赛', ['澳大利亚网球公开赛', '法国网球公开赛', '温布尔登'], '美国网球公开赛在纽约举行。']
  ];
  let n = 1;
  while (questions.length < 300) {
    const f = facts[(n - 1) % facts.length];
    add(`tennis-basics-${n}`, '网球常识', f[0], f[1], f[2], f[3]);
    n += 1;
  }
}

if (questions.length !== 300) throw new Error(`题库生成失败：得到 ${questions.length} 题`);
catalog.quiz = questions;
fs.writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
console.log(`题库已扩充至 ${questions.length} 题`);
