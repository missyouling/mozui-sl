/**
 * MOZUI - 极致 macOS 风格 Serverless 短链接系统 (单文件免编译版)
 * 部署方式：复制全部代码 -> 粘贴到 Cloudflare Worker -> 绑定 KV 命名空间 (变量名为 KV) -> 完成！
 * 支持环境变量配置：ADMIN_PWD_DEFAULT (默认密码), WHITELIST_IPS (IP白名单)
 * 作者博客：mozui.cn | GitHub: github.com/missyouling/mozui-sl
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (method === 'GET' && path === '/') {
      return new Response(renderIndexHtml(), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
    }
    if (method === 'POST' && path === '/api/set-link') {
      return await handleSetLink(request, env);
    }
    if (method === 'POST' && path === '/api/admin/action') {
      return await handleAdminAction(request, env);
    }
    if (method === 'GET' && path !== '/') {
      return await handleRedirectOrAdmin(request, env, ctx, url);
    }

    return new Response('Not Found', { status: 404 });
  }
};

// ==========================================
// 后端核心业务逻辑
// ==========================================

async function handleSetLink(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  
  const whitelistStr = env.WHITELIST_IPS || "";
  const whitelistArray = whitelistStr.split(',').map(item => item.trim());
  const isDynamicWhitelisted = await env.KV.get("whitelist_ip:" + ip);
  const isWhitelisted = whitelistArray.includes(ip) || !!isDynamicWhitelisted;

  let usage = 0;
  let rlKey = "";
  
  if (!isWhitelisted && ip !== "unknown") {
    const dateStr = new Date().toISOString().split("T")[0];
    rlKey = `rate_limit:${ip}:${dateStr}`;
    usage = parseInt(await env.KV.get(rlKey) || "0");
    if (usage >= 10) {
      return jsonResponse({ error: "为了防止滥用，单个网络每天最多生成 10 个短链接哦" }, 429);
    }
  }

  const body = await request.json();
  let link = body.link;
  let id = body.slug;
  let ttl = body.ttl;

  if (!/^https?:\/\//i.test(link)) link = "https://" + link;

  const urlHash = await sha256(link);
  const existingSlug = await env.KV.get("url:" + urlHash);
  if (existingSlug) {
    const actuallyExists = await env.KV.get(existingSlug);
    if (actuallyExists) {
      return jsonResponse({ error: `该长链接已存在，对应的短链为 /${existingSlug}`, existingId: existingSlug }, 409);
    }
  }

  if (id) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return jsonResponse({ error: "后缀格式错误" }, 400);
    if (id === "admin" || id === "admin_pwd" || id.startsWith("url:") || id.startsWith("rate_limit:") || id.startsWith("whitelist_ip:")) {
      return jsonResponse({ error: "保留关键字，无法使用" }, 400);
    }
    if (await env.KV.get(id)) return jsonResponse({ error: "该自定义后缀已被占用" }, 409);
  } else {
    id = generateRandomLetters(4);
    let attempts = 0;
    while (await env.KV.get(id) && attempts < 5) { id = generateRandomLetters(4); attempts++; }
    if (attempts === 5) id = Math.random().toString(36).substring(2, 6);
  }

  const options = { metadata: { url: link, clicks: 0 } };
  const revOptions = {}; 
  let expireAt = undefined;
  
  if (ttl && ttl >= 60) {
    options.expirationTtl = ttl;
    revOptions.expirationTtl = ttl;
    expireAt = Math.floor(Date.now() / 1000) + ttl;
    options.metadata.expireAt = expireAt;
  }

  const dataToSave = JSON.stringify({ url: link, clicks: 0, expireAt });
  await env.KV.put(id, dataToSave, options);
  await env.KV.put("url:" + urlHash, id, revOptions);
  
  if (!isWhitelisted && ip !== "unknown") {
    await env.KV.put(rlKey, (usage + 1).toString(), { expirationTtl: 86400 });
  }
  
  return jsonResponse({ id });
}

async function handleAdminAction(request, env) {
  const body = await request.json();
  const defaultPwd = env.ADMIN_PWD_DEFAULT || "admin888*";
  const currentPwd = (await env.KV.get("admin_pwd")) || defaultPwd;
  
  if (body.pwd !== currentPwd) return jsonResponse({ error: "Unauthorized" }, 401);

  if (body.action === "change_pwd") {
    if (!body.newPwd || body.newPwd.length < 3) return jsonResponse({ error: "密码太短" }, 400);
    await env.KV.put("admin_pwd", body.newPwd);
    return jsonResponse({ success: true });
  }
  
  if (body.action === "whitelist_ip") {
    const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
    if (clientIp !== "unknown") {
      await env.KV.put("whitelist_ip:" + clientIp, "true", { expirationTtl: 2592000 });
      return jsonResponse({ success: true });
    }
    return jsonResponse({ error: "无法获取网络标识" }, 400);
  }

  if (body.action === "delete") {
    const rawData = await env.KV.get(body.id);
    if (rawData) {
      let url = rawData;
      try { const p = JSON.parse(rawData); if (p.url) url = p.url; } catch(e){}
      const hash = await sha256(url);
      await env.KV.delete("url:" + hash);
    }
    await env.KV.delete(body.id);
    return jsonResponse({ success: true });
  }

  if (body.action === "edit") {
    const rawData = await env.KV.get(body.id);
    if (!rawData) return jsonResponse({ error: "找不到该链接" }, 404);
    
    let parsed = {};
    try { parsed = JSON.parse(rawData); } catch(e) { parsed = { url: rawData, clicks: 0 }; }
    
    const oldUrl = parsed.url;
    const newUrl = body.newUrl;

    if (oldUrl !== newUrl) {
      const newHash = await sha256(newUrl);
      const existing = await env.KV.get("url:" + newHash);
      if (existing && existing !== body.id) {
        return jsonResponse({ error: `该目标链接已被短链 /${existing} 占用` }, 409);
      }
      const oldHash = await sha256(oldUrl);
      await env.KV.delete("url:" + oldHash);
      const revOptions = {};
      if (parsed.expireAt) revOptions.expiration = parsed.expireAt;
      await env.KV.put("url:" + newHash, body.id, revOptions);
    }

    parsed.url = newUrl;
    const writeOptions = { metadata: { url: newUrl, clicks: parsed.clicks || 0, expireAt: parsed.expireAt } };
    if (parsed.expireAt) writeOptions.expiration = parsed.expireAt;
    
    await env.KV.put(body.id, JSON.stringify(parsed), writeOptions);
    return jsonResponse({ success: true });
  }
  return jsonResponse({ error: "无效指令" }, 400);
}

async function handleRedirectOrAdmin(request, env, ctx, urlObj) {
  let paramId = urlObj.pathname.slice(1); 
  if (paramId === "assets" || paramId === "api" || paramId === "favicon.ico") return new Response('Not Found', { status: 404 });

  const isStatRequest = paramId.endsWith("+");
  const id = isStatRequest ? paramId.slice(0, -1) : paramId;

  if (isStatRequest && id === "admin") {
    const pwd = urlObj.searchParams.get("pwd");
    const defaultPwd = env.ADMIN_PWD_DEFAULT || "admin888*";
    const currentPwd = (await env.KV.get("admin_pwd")) || defaultPwd;
    
    if (pwd !== currentPwd) return htmlResponse(renderUnauthorizedHtml(), 401);

    const list = await env.KV.list({ limit: 1000 });
    const validKeys = list.keys.filter(k => k.name !== "admin_pwd" && !k.name.startsWith("url:") && !k.name.startsWith("rate_limit:") && !k.name.startsWith("whitelist_ip:"));
    
    const items = await Promise.all(validKeys.map(async (k) => {
      const meta = k.metadata || {};
      let url = meta.url;
      let clicks = meta.clicks || 0;
      if (!url) {
        const raw = await env.KV.get(k.name);
        if (raw) {
          url = raw;
          try { const p = JSON.parse(raw); if (p && p.url) { url = p.url; clicks = p.clicks || 0; } } catch(e) {}
        } else url = "未知";
      }
      return { id: k.name, url, clicks, expireAt: k.expiration };
    }));
    
    items.sort((a, b) => b.clicks - a.clicks);
    return htmlResponse(renderAdminHtml(items, pwd));
  }

  if (isStatRequest) {
    const rawData = await env.KV.get(id);
    if (!rawData) return htmlResponse(renderErrorHtml("链接不存在或已焚毁"), 404);
    let targetUrl = rawData, clicks = 0;
    try { const p = JSON.parse(rawData); if (p && p.url) { targetUrl = p.url; clicks = p.clicks || 0; } } catch (e) {}
    return htmlResponse(renderStatHtml(id, targetUrl, clicks));
  }

  const rawData = await env.KV.get(id);
  if (!rawData) return htmlResponse(renderErrorHtml("链接不存在或已焚毁"), 404);
  let targetUrl = rawData, clicks = 0, expireAt = undefined;
  try { const p = JSON.parse(rawData); if (p && p.url) { targetUrl = p.url; clicks = p.clicks || 0; expireAt = p.expireAt; } } catch (e) {}

  ctx.waitUntil((async () => {
    const newData = JSON.stringify({ url: targetUrl, clicks: clicks + 1, expireAt });
    const writeOptions = { metadata: { url: targetUrl, clicks: clicks + 1, expireAt } };
    if (expireAt) writeOptions.expiration = expireAt;
    await env.KV.put(id, newData, writeOptions);
  })());

  return Response.redirect(targetUrl, 302);
}

// ==========================================
// 辅助工具与渲染模板
// ==========================================

function jsonResponse(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }); }
function htmlResponse(html, status = 200) { return new Response(html, { status, headers: { 'Content-Type': 'text/html;charset=UTF-8' } }); }
function generateRandomLetters(length) { const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'; let result = ''; for (let i = 0; i < length; i++) result += chars.charAt(Math.floor(Math.random() * chars.length)); return result; }
async function sha256(message) { const msgBuffer = new TextEncoder().encode(message); const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer); const hashArray = Array.from(new Uint8Array(hashBuffer)); return hashArray.map(b => b.toString(16).padStart(2, '0')).join(''); }

function renderErrorHtml(msg) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Oops!</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275.5%27%20fill%3D%27%230071E3%27%2F%3E%3Cpath%20d%3D%27M10%2013a5%205%200%200%200%207.54.54l3-3a5%205%200%200%200-7.07-7.07l-1.72%201.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3Cpath%20d%3D%27M14%2011a5%205%200%200%200-7.54-.54l-3%203a5%205%200%200%200%207.07%207.07l1.71-1.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3C%2Fsvg%3E"><style>body{font-family:-apple-system,sans-serif;background:#f4f4f4;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;} .box{background:white;padding:40px 60px;border-radius:24px;box-shadow:0 12px 48px rgba(0,0,0,0.1);text-align:center;} h2{margin:0 0 10px 0;color:#1d1d1f;font-size:24px;} p{color:#6e6e73;margin:0;font-size:15px;}</style></head><body><div class="box"><h2>❌ 访问失败</h2><p>${msg}</p></div></body></html>`;
}

function renderUnauthorizedHtml() {
  return renderErrorHtml("🔒 访问受限，请输入正确的访问凭证");
}

function renderStatHtml(id, url, clicks) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>统计 - MOZUI</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275.5%27%20fill%3D%27%230071E3%27%2F%3E%3Cpath%20d%3D%27M10%2013a5%205%200%200%200%207.54.54l3-3a5%205%200%200%200-7.07-7.07l-1.72%201.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3Cpath%20d%3D%27M14%2011a5%205%200%200%200-7.54-.54l-3%203a5%205%200%200%200%207.07%207.07l1.71-1.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3C%2Fsvg%3E"><style>body{font-family:-apple-system,sans-serif;background:#f4f4f4;background-image:url('https://random.mozuiapp.com/?day=random');background-size:cover;background-position:center;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;color:#1D1D1F;}.card{background:rgba(255,255,255,0.65);backdrop-filter:blur(40px) saturate(180%);-webkit-backdrop-filter:blur(40px) saturate(180%);padding:3rem 2.5rem;border-radius:28px;border:1px solid rgba(255,255,255,0.4);box-shadow:0 12px 48px rgba(0,0,0,0.12);text-align:center;max-width:420px;width:90%;z-index:10;}h2{margin:0 0 5px 0;font-size:24px;font-weight:600;}.slug{font-size:14px;color:#86868B;margin-bottom:25px;font-weight:500;}.number{font-size:72px;font-weight:700;color:#0071E3;margin:10px 0;letter-spacing:-2px;}.label{color:#86868B;font-size:15px;margin-bottom:30px;font-weight:500;}.url-box{word-break:break-all;font-size:14px;color:#1D1D1F;background:rgba(255,255,255,0.6);padding:14px;border-radius:16px;margin-bottom:30px;border:1px solid rgba(0,0,0,0.05);text-align:left;line-height:1.5;}.back-btn{display:inline-block;padding:14px 32px;background:#0071E3;color:white;text-decoration:none;border-radius:20px;font-weight:600;transition:background 0.2s;}.back-btn:hover{background:#147BE5;}</style></head><body><div class="card"><h2>访问统计</h2><div class="slug">/${id}</div><div class="number">${clicks}</div><div class="label">累计跳转次数</div><div class="url-box"><span style="color:#86868B;font-size:12px;display:block;margin-bottom:4px;">目标链接：</span>${url}</div><a href="/" class="back-btn">返回生成短链</a></div><div style="position: absolute; bottom: 30px; width: 100%; text-align: center; font-size: 13px; color: rgba(255, 255, 255, 0.8); text-shadow: 0 1px 4px rgba(0,0,0,0.2); font-weight: 500; z-index:1;">MOZUI 短链接 | GitHub: <a href="https://github.com/missyouling/mozui-sl" target="_blank" style="color: #fff; text-decoration: none;">missyouling/mozui-sl</a></div></body></html>`;
}

function renderIndexHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MOZUI 短链接生成器</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275.5%27%20fill%3D%27%230071E3%27%2F%3E%3Cpath%20d%3D%27M10%2013a5%205%200%200%200%207.54.54l3-3a5%205%200%200%200-7.07-7.07l-1.72%201.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3Cpath%20d%3D%27M14%2011a5%205%200%200%200-7.54-.54l-3%203a5%205%200%200%200%207.07%207.07l1.71-1.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3C%2Fsvg%3E">
  <style>
    :root { --app-text: #1D1D1F; --app-secondary-text: #86868B; --apple-blue: #0071E3; --apple-blue-hover: #147BE5; --border-color: rgba(0, 0, 0, 0.08); --border-radius-input: 16px; --border-radius-card: 28px; }
    body { font-family: -apple-system, "SF Pro Display", sans-serif; margin: 0; padding: 0; color: var(--app-text); min-height: 100vh; display: flex; justify-content: center; align-items: center; background-image: url('https://random.mozuiapp.com/?day=random'); background-size: cover; background-position: center; background-attachment: fixed; }
    .container { width: 100%; padding: 2rem 1rem; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; }
    .glass-panel { background: rgba(255, 255, 255, 0.55); backdrop-filter: blur(30px) saturate(180%); -webkit-backdrop-filter: blur(30px) saturate(180%); padding: 3.5rem 3rem; border-radius: var(--border-radius-card); border: 1px solid rgba(255, 255, 255, 0.4); box-shadow: 0 12px 48px rgba(0, 0, 0, 0.12); width: 100%; max-width: 540px; box-sizing: border-box; z-index: 10; }
    h1 { font-size: 38px; font-weight: 700; margin: 0 0 2.5rem 0; letter-spacing: -0.04em; text-align: center; }
    .input-group { display: flex; flex-direction: column; gap: 16px; margin-bottom: 2.5rem; }
    input { width: 100%; font-size: 17px; padding: 16px 20px; border: 1px solid var(--border-color); border-radius: var(--border-radius-input); background: rgba(255, 255, 255, 0.6); color: var(--app-text); transition: all 0.2s; outline: none; box-sizing: border-box; }
    input:focus { background: #fff; border-color: var(--apple-blue); box-shadow: 0 0 0 4px rgba(0, 113, 227, 0.15); }
    .row { display: flex; gap: 12px; }
    .custom-select { position: relative; flex: 1; user-select: none; }
    .select-trigger { width: 100%; font-size: 17px; padding: 16px 20px; border: 1px solid var(--border-color); border-radius: var(--border-radius-input); background: rgba(255, 255, 255, 0.6); display: flex; justify-content: space-between; align-items: center; cursor: pointer; transition: all 0.2s; box-sizing: border-box; }
    .custom-select.active .select-trigger { background: #fff; border-color: var(--apple-blue); box-shadow: 0 0 0 4px rgba(0, 113, 227, 0.15); }
    .chevron { width: 16px; height: 16px; stroke: var(--app-secondary-text); transition: transform 0.2s; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .custom-select.active .chevron { transform: rotate(180deg); stroke: var(--apple-blue); }
    .select-menu { position: absolute; top: calc(100% + 8px); left: 0; width: 100%; background: rgba(255, 255, 255, 0.85); backdrop-filter: blur(40px) saturate(200%); border: 1px solid rgba(255,255,255,0.5); border-radius: 20px; box-shadow: 0 10px 40px rgba(0,0,0,0.15); padding: 6px; box-sizing: border-box; z-index: 100; opacity: 0; visibility: hidden; transform: translateY(-10px); transition: all 0.2s; }
    .custom-select.active .select-menu { opacity: 1; visibility: visible; transform: translateY(0); }
    .select-option { padding: 12px 16px; font-size: 16px; border-radius: 14px; cursor: pointer; transition: all 0.1s; }
    .select-option:hover { background: var(--apple-blue); color: white; }
    .select-option.selected { background: rgba(0, 113, 227, 0.1); color: var(--apple-blue); font-weight: 600; }
    .slug-tooltip { font-size: 13px; color: var(--app-secondary-text); text-align: center; margin-top: -4px; margin-bottom: 8px; }
    .generate-btn { width: 100%; padding: 16px 28px; font-size: 17px; font-weight: 600; border-radius: var(--border-radius-input); border: none; background: var(--apple-blue); color: white; cursor: pointer; transition: all 0.2s; }
    .generate-btn:hover { background: var(--apple-blue-hover); }
    .generate-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    
    .result-section { display: none; text-align: center; animation: fadeIn 0.4s; }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
    .result-label { font-size: 14px; font-weight: 500; color: var(--app-secondary-text); margin-bottom: 1rem; }
    .link-box { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1.2rem 1.5rem; background: rgba(255, 255, 255, 0.5); border-radius: 16px; border: 1px solid rgba(0, 0, 0, 0.05); margin-bottom: 1.5rem; }
    .short-link { font-size: 18px; font-weight: 500; color: var(--apple-blue); text-decoration: none; word-break: break-all; }
    .copy-btn { padding: 8px 18px; font-size: 14px; font-weight: 600; border-radius: 20px; border: none; background: var(--app-text); color: white; cursor: pointer; transition: all 0.2s; white-space: nowrap; }
    .copy-btn:hover { opacity: 0.85; }
    .qr-container { display: flex; flex-direction: column; align-items: center; padding: 1.5rem; background: rgba(255, 255, 255, 0.6); border-radius: var(--border-radius-input); }
    .qr-code { width: 150px; height: 150px; border-radius: 12px; margin-bottom: 12px; }
    .qr-tip { font-size: 13px; color: var(--app-secondary-text); margin: 0; }
    
    .toast-container { position: fixed; top: 32px; left: 50%; transform: translateX(-50%); z-index: 9999; pointer-events: none; }
    .toast-message { background: rgba(255, 255, 255, 0.9); backdrop-filter: blur(24px); border-radius: 100px; padding: 12px 24px; font-size: 14px; font-weight: 600; box-shadow: 0 8px 32px rgba(0,0,0,0.12); border: 1px solid rgba(0,0,0,0.05); animation: toastIn 0.3s forwards, toastOut 0.4s 2.5s forwards; }
    @keyframes toastIn { from { opacity: 0; transform: translateY(-30px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes toastOut { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-20px); } }

    .footer { margin-top: 1.5rem; text-align: center; font-size: 13px; color: rgba(255, 255, 255, 0.8); text-shadow: 0 1px 4px rgba(0,0,0,0.2); font-weight: 500; z-index: 1; }
    .footer a { color: #fff; text-decoration: none; transition: opacity 0.2s; }
    .footer a:hover { opacity: 0.8; text-decoration: underline; }
  </style>
</head>
<body>
<a href="https://github.com/missyouling/mozui-sl" target="_blank" aria-label="GitHub 仓库" style="position:fixed;top:18px;right:18px;z-index:100;opacity:0.9;transition:opacity 0.2s,transform 0.2s;display:block" onmouseover="this.style.opacity=1;this.style.transform='scale(1.08)'" onmouseout="this.style.opacity=0.9;this.style.transform='scale(1)'">
  <svg width="34" height="34" viewBox="0 0 16 16" fill="#ffffff" style="filter:drop-shadow(0 1px 4px rgba(0,0,0,0.35))"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>
</a>

  <div id="toastRoot"></div>
  <div class="container">
    <div class="glass-panel">
      <h1>MOZUI 短链接</h1>
      <div class="input-group">
        <input type="url" id="longUrl" placeholder="此处输入或粘贴长链接...">
        <div class="row">
          <input type="text" id="customSlug" placeholder="自定义后缀 (可选)" maxlength="20" style="flex: 1.5">
          <div class="custom-select" id="ttlSelect">
            <div class="select-trigger" onclick="toggleSelect(event)">
              <span id="ttlLabel">永久有效</span>
              <svg class="chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </div>
            <div class="select-menu">
              <div class="select-option selected" onclick="chooseTtl(0, '永久有效', this)">永久有效</div>
              <div class="select-option" onclick="chooseTtl(3600, '1 小时', this)">1 小时</div>
              <div class="select-option" onclick="chooseTtl(86400, '1 天', this)">1 天</div>
              <div class="select-option" onclick="chooseTtl(604800, '7 天', this)">7 天</div>
            </div>
          </div>
        </div>
        <div class="slug-tooltip">* 留空默认生成 4 位随机字母。自定义支持字母、数字、- 及 _。</div>
        <button class="generate-btn" id="genBtn" onclick="generate()">生成短链接</button>
      </div>
      
      <div class="result-section" id="resultSec">
        <p class="result-label">生成结果</p>
        <div class="link-box">
          <a href="#" target="_blank" class="short-link" id="resLink"></a>
          <button class="copy-btn" id="copyBtn" onclick="copyToClip()">复制链接</button>
        </div>
        <div class="qr-container">
          <img id="qrImg" class="qr-code" src="" alt="QR">
          <p class="qr-tip">手机扫码即可直接访问</p>
          <p style="margin:8px 0 0;font-size:12px;color:#0071E3;font-weight:500">💡 在浏览器网址末尾加 + 号可查看访问统计</p>
        </div>
      </div>
    </div>
    

  </div>

  <script>
    window.onload = () => {
      const params = new URLSearchParams(window.location.search);
      const queryUrl = params.get('url');
      if (queryUrl) {
        document.getElementById('longUrl').value = queryUrl;
        setTimeout(() => showToast('💡 已自动填入当前网页链接'), 500);
      }
    };

    let currentTtl = 0;
    let toastTimer;

    function showToast(msg) {
      const root = document.getElementById('toastRoot');
      root.innerHTML = \`<div class="toast-container"><div class="toast-message">\${msg}</div></div>\`;
      if(toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => root.innerHTML = '', 3000);
    }

    function toggleSelect(e) { e.stopPropagation(); document.getElementById('ttlSelect').classList.toggle('active'); }
    function chooseTtl(val, label, el) {
      currentTtl = val;
      document.getElementById('ttlLabel').innerText = label;
      document.querySelectorAll('.select-option').forEach(n => n.classList.remove('selected'));
      el.classList.add('selected');
      document.getElementById('ttlSelect').classList.remove('active');
    }
    document.addEventListener('click', e => {
      const sel = document.getElementById('ttlSelect');
      if(sel && !sel.contains(e.target)) sel.classList.remove('active');
    });

    async function generate() {
      const link = document.getElementById('longUrl').value.trim();
      const slug = document.getElementById('customSlug').value.trim();
      if(!link) { showToast('⚠️ 请输入长链接'); return; }
      
      const btn = document.getElementById('genBtn');
      btn.innerText = '正在处理...'; btn.disabled = true;

      try {
        const res = await fetch('/api/set-link', {
          method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ link, slug, ttl: currentTtl === 0 ? undefined : currentTtl })
        });
        const data = await res.json();
        
        if (data.existingId) {
           showResult(data.existingId);
           copyToClip(data.existingId);
           showToast('⚠️ 链接已存在，已为您自动提取并复制！');
        } else if (res.status !== 200) {
           showToast('❌ ' + (data.error || '生成失败'));
        } else {
           showResult(data.id);
           showToast('✅ 生成成功');
        }
      } catch(e) {
        showToast('❌ 网络错误');
      } finally {
        btn.innerText = '生成短链接'; btn.disabled = false;
      }
    }

    function showResult(id) {
      const fullUrl = window.location.protocol + '//' + window.location.host + '/' + id;
      document.getElementById('resLink').innerText = fullUrl;
      document.getElementById('resLink').href = fullUrl;
      document.getElementById('qrImg').src = 'https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=10&data=' + encodeURIComponent(fullUrl);
      document.getElementById('resultSec').style.display = 'block';
      document.getElementById('copyBtn').innerText = '复制链接';
    }

    function copyToClip(forceId) {
      const url = forceId ? (window.location.protocol + '//' + window.location.host + '/' + forceId) : document.getElementById('resLink').innerText;
      navigator.clipboard.writeText(url).then(() => {
        document.getElementById('copyBtn').innerText = '已复制';
        if(!forceId) showToast('✅ 链接已复制到剪贴板');
      });
    }
  </script>
</body>
</html>`;
}

function renderAdminHtml(items, pwd) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>总控台 - MOZUI 短链接</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275.5%27%20fill%3D%27%230071E3%27%2F%3E%3Cpath%20d%3D%27M10%2013a5%205%200%200%200%207.54.54l3-3a5%205%200%200%200-7.07-7.07l-1.72%201.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3Cpath%20d%3D%27M14%2011a5%205%200%200%200-7.54-.54l-3%203a5%205%200%200%200%207.07%207.07l1.71-1.71%27%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3C%2Fsvg%3E">
  <style>
    body { font-family: -apple-system, "SF Pro Display", sans-serif; background-color: #f4f4f4; background-image: url('https://random.mozuiapp.com/?day=random'); background-size: cover; background-position: center; margin: 0; color: #1D1D1F; height: 100vh; overflow: hidden; padding: 40px 20px; box-sizing: border-box; }
    .dashboard { max-width: 1240px; height: 100%; display: flex; flex-direction: column; margin: 0 auto; background: rgba(255, 255, 255, 0.45); backdrop-filter: blur(40px); padding: 35px 40px; border-radius: 32px; border: 1px solid rgba(255,255,255,0.4); box-shadow: 0 12px 48px rgba(0,0,0,0.12); box-sizing: border-box; }
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 25px; flex-shrink: 0; }
    h1 { margin: 0; font-size: 32px; font-weight: 700; letter-spacing: -0.02em; }
    .controls { display: flex; align-items: center; gap: 16px; }
    .search-box { position: relative; width: 220px; }
    .search-input { width: 100%; padding: 10px 14px 10px 36px; border-radius: 20px; border: 1px solid rgba(0,0,0,0.08); background: rgba(255,255,255,0.6); font-size: 14px; font-weight: 500; color: #1D1D1F; outline: none; transition: all 0.2s; box-sizing: border-box; }
    .search-input:focus { background: #fff; border-color: #0071E3; box-shadow: 0 0 0 3px rgba(0, 113, 227, 0.15); }
    .search-icon { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); width: 15px; height: 15px; stroke: rgba(60, 60, 67, 0.5); stroke-width: 2.2; fill: none; stroke-linecap: round; pointer-events: none; }
    .btn-icon-only { display: flex; align-items: center; justify-content: center; width: 38px; height: 38px; border-radius: 50%; border: 1px solid rgba(0,0,0,0.08); background: rgba(255,255,255,0.6); cursor: pointer; transition: all 0.2s; color: #1D1D1F; padding: 0; }
    .btn-icon-only svg { width: 16px; height: 16px; stroke: currentColor; stroke-width: 2.2; fill: none; stroke-linecap: round; stroke-linejoin: round; }
    .btn-icon-only:hover { background: #FFFFFF; border-color: #0071E3; color: #0071E3; box-shadow: 0 2px 8px rgba(0,113,227,0.15); }
    .total-count { font-size: 14px; color: #6E6E73; font-weight: 500; background: rgba(0,0,0,0.05); padding: 8px 16px; border-radius: 20px; }
    .grid { flex: 1; overflow-y: auto; display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; align-content: start; padding-right: 12px; padding-bottom: 20px; }
    @media (max-width: 1000px) { .grid { grid-template-columns: repeat(3, 1fr); } }
    @media (max-width: 768px) { .grid { grid-template-columns: repeat(2, 1fr); } }
    .grid::-webkit-scrollbar { width: 6px; }
    .grid::-webkit-scrollbar-track { background: transparent; }
    .grid::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.15); border-radius: 10px; }
    .card { background: rgba(255, 255, 255, 0.75); border-radius: 20px; padding: 18px; border: 1px solid rgba(0,0,0,0.05); transition: all 0.2s; box-shadow: 0 4px 12px rgba(0,0,0,0.03); display: flex; flex-direction: column; }
    .card:hover { transform: translateY(-3px); background: rgba(255, 255, 255, 0.95); box-shadow: 0 8px 24px rgba(0,0,0,0.08); }
    .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; gap: 8px; }
    .card-id { font-size: 17px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .badges { display: flex; gap: 4px; align-items: center; flex-shrink: 0; }
    .card-clicks { font-size: 12px; font-weight: 600; color: #0071E3; background: rgba(0,113,227,0.1); padding: 3px 8px; border-radius: 10px; margin-right: 4px; }
    .action-btn { background: none; border: none; cursor: pointer; padding: 6px; border-radius: 8px; display: flex; transition: background 0.2s; }
    .action-btn:hover { background: rgba(0,0,0,0.08); }
    .action-btn svg { width: 14px; height: 14px; stroke: #6E6E73; stroke-width: 2.2; fill: none; stroke-linecap: round; }
    .btn-copy:hover svg { stroke: #0071E3; }
    .btn-delete:hover svg { stroke: #FF3B30; }
    .card-url { font-size: 13px; color: #6E6E73; word-break: break-all; margin-bottom: 14px; line-height: 1.4; flex-grow: 1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .card-footer { font-size: 12px; font-weight: 500; border-top: 1px solid rgba(0,0,0,0.05); padding-top: 12px; }
    .permanent { color: #34C759; }
    .timer { color: #FF9F0A; font-variant-numeric: tabular-nums; }
    .expired { color: #FF3B30; }
    .pagination { display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: 20px; flex-shrink: 0; }
    .page-btn { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 50%; border: 1px solid rgba(0,0,0,0.08); background: rgba(255,255,255,0.6); cursor: pointer; transition: all 0.2s; padding: 0; }
    .page-btn svg { width: 18px; height: 18px; stroke: #1D1D1F; stroke-width: 2.5; fill: none; stroke-linecap: round; stroke-linejoin: round; }
    .page-btn:hover:not(:disabled) { background: #fff; border-color: #0071E3; box-shadow: 0 2px 8px rgba(0,113,227,0.15); }
    .page-btn:hover:not(:disabled) svg { stroke: #0071E3; }
    .page-btn:disabled { opacity: 0.4; cursor: not-allowed; background: transparent; }
    .page-number-indicator { font-size: 14px; font-weight: 600; min-width: 40px; text-align: center; }
    .toast-container { position: fixed; top: 32px; left: 50%; transform: translateX(-50%); z-index: 9999; pointer-events: none; }
    .toast-message { background: rgba(255, 255, 255, 0.9); backdrop-filter: blur(24px); border-radius: 100px; padding: 12px 24px; font-size: 14px; font-weight: 600; box-shadow: 0 8px 32px rgba(0,0,0,0.12); border: 1px solid rgba(0,0,0,0.05); animation: toastIn 0.3s forwards, toastOut 0.4s 2.5s forwards; }
    @keyframes toastIn { from { opacity: 0; transform: translateY(-30px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes toastOut { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-20px); } }
    .modal-overlay { position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.4); z-index: 999; display: flex; justify-content: center; align-items: center; opacity: 0; pointer-events: none; transition: opacity 0.2s; }
    .modal-overlay.show { opacity: 1; pointer-events: auto; }
    .modal-content { background: rgba(255, 255, 255, 0.85); backdrop-filter: blur(40px); padding: 30px; border-radius: 24px; width: 90%; max-width: 420px; box-shadow: 0 20px 60px rgba(0,0,0,0.2); transform: scale(0.95); transition: transform 0.2s; }
    .modal-overlay.show .modal-content { transform: scale(1); }
    .modal-title { margin: 0 0 15px 0; font-size: 20px; font-weight: 600; }
    .modal-input { width: 100%; padding: 14px; border-radius: 12px; border: 1px solid rgba(0,0,0,0.1); background: rgba(255,255,255,0.8); font-size: 15px; margin-bottom: 20px; outline: none; box-sizing: border-box; }
    .modal-input:focus { border-color: #0071E3; box-shadow: 0 0 0 3px rgba(0, 113, 227, 0.15); }
    .modal-actions { display: flex; gap: 10px; justify-content: flex-end; }
    .modal-btn { padding: 10px 20px; border-radius: 12px; border: none; font-size: 14px; font-weight: 600; cursor: pointer; transition: all 0.2s; }
    .btn-cancel { background: rgba(0,0,0,0.08); } .btn-cancel:hover { background: rgba(0,0,0,0.12); }
    .btn-primary { background: #0071E3; color: white; } .btn-primary:hover { background: #147BE5; }
    .btn-danger { background: #FF3B30; color: white; } .btn-danger:hover { background: #D70015; }
    .footer { text-align: center; font-size: 13px; color: #4b5563; margin-top: 20px; flex-shrink: 0; font-weight: 500; }
    .footer a { color: #0071E3; text-decoration: none; }
    .footer a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div id="toastContainer"></div>
  <div class="dashboard">
    <div class="header">
      <h1>总控台</h1>
      <div class="controls">
        <div class="search-box">
          <input type="text" id="searchInput" class="search-input" placeholder="搜索后缀或长链接..." oninput="handleSearch(this.value)">
          <svg class="search-icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        </div>
        <button class="btn-icon-only" onclick="whitelistCurrentIp()" title="信任当前网络环境">
          <svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
        </button>
        <button class="btn-icon-only" onclick="openPwdModal()" title="修改管理密码">
          <svg viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
        </button>
        <div class="total-count" id="totalCount">共 ${items.length} 个</div>
      </div>
    </div>
    <div class="grid" id="grid"></div>
    <div class="pagination" id="pagination"></div>
  </div>
  <div class="modal-overlay" id="modal"><div class="modal-content" id="modal-body"></div></div>

  <script>
    const allItems = ${JSON.stringify(items)};
    const pwd = "${pwd}";
    const ITEMS_PER_PAGE = 20;
    let filteredItems = [...allItems];
    let currentPage = 1;
    let currentEditingId = null;
    let toastTimer = null;

    function showToast(msg) {
      const tc = document.getElementById('toastContainer');
      tc.innerHTML = \`<div class="toast-container"><div class="toast-message">\${msg}</div></div>\`;
      if(toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => tc.innerHTML = '', 3000);
    }
    function copyLink(id) { navigator.clipboard.writeText(window.location.origin + '/' + id).then(() => showToast('✅ 链接已复制')); }

    async function whitelistCurrentIp() {
      const res = await fetch('/api/admin/action', { method: 'POST', body: JSON.stringify({ action: 'whitelist_ip', pwd }) });
      const data = await res.json();
      data.success ? showToast('🛡️ 当前网络已加入白名单！') : showToast('❌ 授权失败');
    }

    function handleSearch(query) {
      const q = query.toLowerCase().trim();
      filteredItems = allItems.filter(item => item.id.toLowerCase().includes(q) || item.url.toLowerCase().includes(q));
      document.getElementById('totalCount').innerText = \`共 \${filteredItems.length} 个\`;
      renderPage(1);
    }

    function renderPage(page) {
      currentPage = page;
      const start = (page - 1) * ITEMS_PER_PAGE;
      const paginated = filteredItems.slice(start, start + ITEMS_PER_PAGE);
      const grid = document.getElementById('grid');
      if(filteredItems.length === 0) {
         grid.innerHTML = '<p style="text-align:center; width:100%; grid-column:1/-1; margin-top:50px; color:#86868B">未找到匹配的链接</p>';
         document.getElementById('pagination').innerHTML = ''; return;
      }
      grid.innerHTML = paginated.map(item => \`
        <div class="card">
          <div class="card-header">
            <span class="card-id">/\${item.id}</span>
            <div class="badges">
              <span class="card-clicks">\${item.clicks} 次</span>
              <button class="action-btn btn-copy" onclick="copyLink('\${item.id}')" title="复制链接">
                <svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
              </button>
              <button class="action-btn" onclick="openEditModal('\${item.id}', '\${item.url}')" title="编辑">
                <svg viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
              </button>
              <button class="action-btn btn-delete" onclick="openDeleteModal('\${item.id}')" title="删除">
                <svg viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
              </button>
            </div>
          </div>
          <div class="card-url" title="\${item.url}">\${item.url}</div>
          <div class="card-footer">
            \${item.expireAt ? \`<span class="timer" data-expire="\${item.expireAt}">计算中...</span>\` : \`<span class="permanent">永久有效</span>\`}
          </div>
        </div>
      \`).join('');
      renderPagination(); updateTimers();
    }

    function renderPagination() {
      const totalPages = Math.ceil(filteredItems.length / ITEMS_PER_PAGE);
      if (totalPages <= 1) { document.getElementById('pagination').innerHTML = ''; return; }
      document.getElementById('pagination').innerHTML = \`
        <button class="page-btn" \${currentPage === 1 ? 'disabled' : ''} onclick="renderPage(\${currentPage - 1}); document.getElementById('grid').scrollTo(0,0);">
          <svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"></polyline></svg>
        </button>
        <span class="page-number-indicator">\${currentPage} / \${totalPages}</span>
        <button class="page-btn" \${currentPage === totalPages ? 'disabled' : ''} onclick="renderPage(\${currentPage + 1}); document.getElementById('grid').scrollTo(0,0);">
          <svg viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"></polyline></svg>
        </button>
      \`;
    }

    function showModal(html) { document.getElementById('modal-body').innerHTML = html; document.getElementById('modal').classList.add('show'); }
    function hideModal() { document.getElementById('modal').classList.remove('show'); }

    function openPwdModal() {
      showModal(\`
        <h3 class="modal-title">修改管理密码</h3>
        <input type="password" id="new-pwd-input" class="modal-input" placeholder="输入新密码 (至少3位)">
        <div class="modal-actions"><button class="modal-btn btn-cancel" onclick="hideModal()">取消</button><button class="modal-btn btn-primary" onclick="submitPwd()">确认</button></div>
      \`);
      document.getElementById('new-pwd-input').focus();
    }
    async function submitPwd() {
      const newPwd = document.getElementById('new-pwd-input').value.trim();
      if(newPwd.length < 3) return showToast('⚠️ 密码太短');
      const res = await fetch('/api/admin/action', { method: 'POST', body: JSON.stringify({ action: 'change_pwd', pwd, newPwd }) });
      if((await res.json()).success) {
        showToast('✅ 密码修改成功！'); setTimeout(() => window.location.href = '/admin+?pwd=' + encodeURIComponent(newPwd), 1000);
      } else showToast('❌ 修改失败');
    }

    function openEditModal(id, url) {
      currentEditingId = id;
      showModal(\`<h3 class="modal-title">编辑 (/\${id})</h3><input type="text" id="edit-input" class="modal-input" value="\${url}"><div class="modal-actions"><button class="modal-btn btn-cancel" onclick="hideModal()">取消</button><button class="modal-btn btn-primary" onclick="submitEdit()">保存</button></div>\`);
    }
    async function submitEdit() {
      const newUrl = document.getElementById('edit-input').value.trim();
      if(!newUrl) return;
      const res = await fetch('/api/admin/action', { method: 'POST', body: JSON.stringify({ action: 'edit', id: currentEditingId, newUrl, pwd }) });
      const data = await res.json();
      if (data.error) return showToast('❌ ' + data.error);
      allItems.find(i => i.id === currentEditingId).url = newUrl;
      handleSearch(document.getElementById('searchInput').value); hideModal(); showToast('✅ 修改成功');
    }

    function openDeleteModal(id) {
      currentEditingId = id;
      showModal(\`<h3 class="modal-title">确定删除吗？</h3><p style="color:#6E6E73;margin-bottom:20px;font-size:14px">删除后短链 <b>/\${id}</b> 将失效。</p><div class="modal-actions"><button class="modal-btn btn-cancel" onclick="hideModal()">取消</button><button class="modal-btn btn-danger" onclick="submitDelete()">销毁</button></div>\`);
    }
    async function submitDelete() {
      await fetch('/api/admin/action', { method: 'POST', body: JSON.stringify({ action: 'delete', id: currentEditingId, pwd }) });
      const idx = allItems.findIndex(i => i.id === currentEditingId);
      if(idx > -1) allItems.splice(idx, 1);
      handleSearch(document.getElementById('searchInput').value); hideModal(); showToast('🗑️ 已销毁');
    }

    function updateTimers() {
      const now = Math.floor(Date.now() / 1000);
      document.querySelectorAll('.timer').forEach(el => {
        const diff = parseInt(el.getAttribute('data-expire')) - now;
        if (diff <= 0) { el.innerHTML = "已焚毁"; el.className = "expired"; } 
        else {
          const d = Math.floor(diff / 86400), h = Math.floor((diff % 86400) / 3600), m = Math.floor((diff % 3600) / 60), s = diff % 60;
          el.innerHTML = "剩余 " + (d>0?d+"天 ":"") + String(h).padStart(2, '0') + ":" + String(m).padStart(2, '0') + ":" + String(s).padStart(2, '0');
        }
      });
    }
    setInterval(updateTimers, 1000); renderPage(1);
  </script>
</body>
</html>`;
}
