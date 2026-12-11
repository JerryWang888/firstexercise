// 发布脚本：把构建好的单文件页面上传到 GitHub 仓库并更新 Pages
// 凭据只在运行时从环境变量读取，不写入任何文件
//
// 用法（在你自己的终端执行）：
//   cd "/Users/a20230810458/Documents/Trae-CN/first exercise"
//   GITHUB_TOKEN=ghp_xxx node chuncang-app/scripts/publish.mjs
//
// token 需要 repo 权限；用完请到 https://github.com/settings/tokens 撤销

import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const OWNER = 'JerryWang888';
const REPO = 'chuncang';
const BRANCH = 'main';
const SOURCE = resolve(import.meta.dirname, '..', '..', 'chuncang', 'index.html');
const SITE = `https://${OWNER.toLowerCase()}.github.io/${REPO}/`;

const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '';

if (!token) {
  console.error('缺少 token。请用：GITHUB_TOKEN=你的token node chuncang-app/scripts/publish.mjs');
  process.exit(1);
}

const headers = {
  Authorization: `token ${token}`,
  Accept: 'application/vnd.github+json',
  'Content-Type': 'application/json',
  'User-Agent': 'chuncang-publish'
};

async function api(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, { ...init, headers });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const exists = await stat(SOURCE).then(() => true).catch(() => false);
if (!exists) {
  console.error(`找不到构建产物：${SOURCE}\n请先在 chuncang-app 目录执行 npm run build`);
  process.exit(1);
}

const me = await api('/user');
if (me.status !== 200) {
  console.error(`token 无效或无权限（HTTP ${me.status}）${me.body?.message ?? ''}`);
  process.exit(1);
}
console.log(`账号：${me.body.login}`);

const html = await readFile(SOURCE);
const current = await api(`/repos/${OWNER}/${REPO}/contents/index.html?ref=${BRANCH}`);
const sha = current.status === 200 ? current.body.sha : undefined;

const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
const put = await api(`/repos/${OWNER}/${REPO}/contents/index.html`, {
  method: 'PUT',
  body: JSON.stringify({
    message: `发布 ${stamp}`,
    content: html.toString('base64'),
    branch: BRANCH,
    ...(sha ? { sha } : {})
  })
});

if (put.status !== 200 && put.status !== 201) {
  console.error(`提交失败（HTTP ${put.status}）${put.body?.message ?? ''}`);
  process.exit(1);
}

console.log(`已提交：${put.body.commit.sha.slice(0, 7)}  ${(html.length / 1024).toFixed(1)} KB`);
console.log(`页面地址：${SITE}（Pages 重建约需 30~60 秒）`);
