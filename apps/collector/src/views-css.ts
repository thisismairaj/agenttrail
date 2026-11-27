// The dashboard's one stylesheet. Spacing on an 8 px grid; colour only for state (ok, failed or alert, warning).
export const CSS = `
:root{--ink:#0f172a;--text:#1e293b;--muted:#64748b;--line:#e2e8f0;--soft:#f1f5f9;--bg:#f8fafc;
--ok:#15803d;--ok-bg:#ecfdf3;--bad:#b91c1c;--bad-bg:#fef2f2;--warn:#b45309;--warn-bg:#fffbeb;--bar:#94a3b8;
--side:#0f172a;--side-text:#cbd5e1;--side-dim:#64748b;
--sans:Inter,ui-sans-serif,system-ui,"Segoe UI",Roboto,sans-serif;--mono:"JetBrains Mono",ui-monospace,"SFMono-Regular",Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;font:14px/1.6 var(--sans);color:var(--text);background:var(--bg);-webkit-font-smoothing:antialiased}
a{color:var(--ink)}code,pre,.mono{font-family:var(--mono);font-size:12.5px}
.app{display:grid;grid-template-columns:232px minmax(0,1fr);min-height:100vh}
.side{background:var(--side);color:var(--side-text);padding:24px 16px;display:flex;flex-direction:column;gap:24px}
.brand{display:flex;align-items:center;gap:8px;color:#fff;font-weight:650;font-size:16px;letter-spacing:-.01em;text-decoration:none}
.brand i{width:10px;height:10px;border-radius:3px;background:#22c55e;display:inline-block}
.proj{border:1px solid #1e293b;border-radius:10px;padding:8px 12px}.proj small{display:block;color:var(--side-dim);font-size:11px;text-transform:uppercase;letter-spacing:.06em}
.proj b{color:#fff;font-weight:600;display:block;overflow-wrap:anywhere}
.nav{display:flex;flex-direction:column;gap:4px}
.nav a{color:var(--side-text);text-decoration:none;padding:8px 12px;border-radius:8px}.nav a:hover{background:#1e293b;color:#fff}
.nav a.on{background:#1e293b;color:#fff;font-weight:600}
.side .out{margin-top:auto;color:var(--side-dim);text-decoration:none;padding:8px 12px}
.content{padding:32px 40px 48px;max-width:1240px;width:100%}
.bar{display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between;margin-bottom:24px}
h1{font-size:22px;line-height:1.3;letter-spacing:-.015em;margin:0;color:var(--ink);font-weight:650}
h2{font-size:15px;margin:40px 0 16px;color:var(--ink);font-weight:600}
.status{display:inline-flex;align-items:center;gap:8px;padding:4px 12px;border-radius:999px;font-size:13px;font-weight:550;text-decoration:none;border:1px solid transparent}
.status::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.s-ok{color:var(--ok);background:var(--ok-bg);border-color:#bbf7d0}.s-bad{color:var(--bad);background:var(--bad-bg);border-color:#fecaca}
.pillwrap{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}.pillwrap small{font-size:12px}
.s-warn{color:var(--warn);background:var(--warn-bg);border-color:#fde68a}
.card,.box,table{background:#fff;border:1px solid var(--line);border-radius:10px}
.box{padding:16px 24px;margin-bottom:24px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:16px}
.card{padding:16px 16px 16px 20px;min-width:0}.card .l{color:var(--muted);font-size:12.5px}
.card .n{font-size:26px;font-weight:650;color:var(--ink);letter-spacing:-.02em;line-height:1.3;overflow-wrap:anywhere}
.trend{font-size:12px;color:var(--muted)}.trend-better{color:var(--ok)}.trend-worse{color:var(--bad)}
.ok{color:var(--ok)}.err{color:var(--bad)}.muted{color:var(--muted)}
table{width:100%;border-collapse:separate;border-spacing:0;overflow:hidden}
th,td{text-align:left;padding:12px 16px;border-bottom:1px solid var(--soft);vertical-align:top}
tr:last-child td{border-bottom:0}th{font-size:12px;color:var(--muted);font-weight:550;background:#fcfdfe}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}td code{white-space:nowrap}
td[data-l="User"],td[data-l="Client"],td[data-l="Time"],td[data-l="Last call"],td[data-l="Last used"],td[data-l="Last seen"],td[data-l="When"]{white-space:nowrap}
pre{margin:0;white-space:pre-wrap;word-break:break-word}
.pill{display:inline-block;padding:0 8px;border-radius:999px;background:var(--soft);color:var(--text);font:12px/1.8 var(--mono);margin:2px 4px 2px 0}
.flag{display:inline-block;margin-top:4px;padding:0 8px;border-radius:999px;background:var(--bad-bg);color:var(--bad);font-size:12px;font-weight:550}
.rate{display:flex;align-items:center;gap:8px;justify-content:flex-end}.rate i{display:block;width:64px;height:6px;border-radius:3px;background:var(--soft);overflow:hidden}
.rate i b{display:block;height:100%;background:var(--bad)}
.seg{display:inline-flex;background:#fff;border:1px solid var(--line);border-radius:8px;padding:2px}
.seg a{padding:4px 12px;border-radius:6px;color:var(--muted);text-decoration:none;font-size:13px}.seg a.on{background:var(--ink);color:#fff}
.chart{position:relative;padding:8px 0 0}.chart svg{display:block;width:100%;height:136px}
.chart .y{position:absolute;top:0;left:0;font-size:11px;color:var(--muted);background:#fff;padding-right:4px}
.axis{display:flex;justify-content:space-between;gap:8px;color:var(--muted);font-size:12px;margin-top:8px}
.legend{display:flex;gap:16px;font-size:12px;color:var(--muted)}.legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;vertical-align:0}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:16px 24px;margin:0}
.facts dt{color:var(--muted);font-size:12px}.facts dd{margin:0;font-weight:600;color:var(--ink);overflow-wrap:anywhere}
.hash{overflow-wrap:anywhere;word-break:break-all}
.tl{list-style:none;margin:0;padding:0 0 0 24px;position:relative}
.tl::before{content:"";position:absolute;left:7px;top:8px;bottom:8px;width:2px;background:var(--line)}
.tl li{position:relative;background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin:0 0 16px 8px}
.tl li::before{content:"";position:absolute;left:-30px;top:16px;width:12px;height:12px;border-radius:50%;background:var(--ok);border:3px solid var(--bg)}
.tl li.e::before{background:var(--bad)}.tl li.a{border-color:#fecaca}
.tl .h{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:baseline}.tl .h code{font-size:13.5px;color:var(--ink);font-weight:600}
.tl details{margin-top:8px}.tl summary{cursor:pointer;color:var(--muted);font-size:12.5px}.tl pre{background:var(--soft);border-radius:8px;padding:8px 12px;margin-top:8px}
form.filter{display:flex;flex-wrap:wrap;gap:16px;align-items:end;margin:0 0 16px}
form.filter label,form.rule label{display:grid;gap:4px;font-size:12.5px;color:var(--muted)}form.filter label{flex:1 1 176px}
input,select{width:100%;padding:8px 12px;border:1px solid #cbd5e1;border-radius:8px;font:inherit;background:#fff;color:var(--text)}
button{padding:8px 16px;border:0;border-radius:8px;background:var(--ink);color:#fff;font:inherit;font-weight:550;cursor:pointer}
button.ghost{background:#fff;color:var(--ink);border:1px solid #cbd5e1}button.link{background:none;color:var(--bad);padding:0}
.empty{padding:32px 24px;text-align:center;color:var(--muted)}.empty b{display:block;color:var(--ink);font-weight:600;margin-bottom:4px}
.banner{padding:12px 16px;border-radius:10px;margin-bottom:24px;border:1px solid}.good{background:var(--ok-bg);color:var(--ok);border-color:#bbf7d0}
.bad{background:var(--bad-bg);color:var(--bad);border-color:#fecaca}
form.login{max-width:400px;margin:15vh auto 0;padding:32px;display:grid;gap:16px}
@media (max-width:900px){
.app{grid-template-columns:1fr}.side{flex-direction:row;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:16px}
.proj{display:none}.nav{flex-direction:row;flex-wrap:wrap;gap:4px}.nav a{padding:4px 8px}.side .out{margin:0 0 0 auto;padding:4px 8px}
.content{padding:24px 16px 40px}}
@media (max-width:700px){
table.rt,table.rt tbody{display:block;width:100%}table.rt tr:first-child{display:none}
table.rt tr{display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;border-bottom:1px solid var(--line);padding:12px 16px}
table.rt td{display:block;border:0;padding:0;text-align:left;min-width:0;white-space:normal}table.rt td.wide{grid-column:1/-1}
table.rt td[data-l]::before{content:attr(data-l);display:block;font-size:11px;color:var(--muted)}
table.rt td.num,.rate{text-align:left;justify-content:flex-start}h1{font-size:20px}}`;
