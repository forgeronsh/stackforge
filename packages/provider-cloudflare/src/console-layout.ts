/**
 * What the console lays out itself, in the kit's tokens: columns, rows, spaces. The kit draws
 * every component; nothing here gives one another look, but for the few blocks (the log
 * explorer, the figures of a chart, the phases of a build) that the kit frames as a sample and
 * that fill the page here.
 *
 * The rules of every Forgeron app hold: one line at most on a screen, and it separates two
 * regions; rows are told apart by the ground under the pointer; a line or a frame, never both.
 */
export const CONSOLE_LAYOUT = `
.fc-stamp{display:block;flex:none;image-rendering:pixelated}
.fc-page{display:flex;flex-direction:column;gap:28px;width:100%;max-width:1240px;margin:0 auto;padding:14px 24px 64px}
.fc-page.fc-narrow{max-width:768px}
.fc-col{display:flex;flex-direction:column;gap:28px;min-width:0}
.fc-side{display:flex;flex-direction:column;gap:20px;min-width:0}
.fc-end{margin-left:auto;display:inline-flex;align-items:center;gap:6px}
.fc-page form,.fc-line form,.fg-tb form{margin:0}
.fc-page a:not([class]){color:inherit}
.fc-prose{margin:0;max-width:62ch}
.fc-num{font-variant-numeric:tabular-nums}
.fc-bad{color:var(--bad)}

.fg-ws-app .fg-main>.fg-tb{padding:0 12px 0 24px;border-bottom:0}
.fg-ws-crumbs{gap:0}
.fg-ws-crumbs .fc-title,.fg-ws-crumbs .fc-crumb{font:700 16px/24px var(--px)}
.fc-title{margin:0;overflow:hidden;color:var(--ink);text-overflow:ellipsis}
.fc-crumb+.fg-faint{margin:0 7px;font:700 16px/24px var(--px)}
.fc-back{display:none}
.fc-pills{display:flex;gap:2px;margin-left:14px}
.fc-pills>a.fc-pill{display:inline-flex;align-items:center;height:28px;padding:0 10px;border-radius:8px;color:var(--ink-2);font:14px/1 var(--ui);text-decoration:none}
.fc-pills>a.fc-pill:hover{background:var(--fill-1)}
.fc-pills>a.fc-pill[aria-current]{background:var(--fill-2);color:var(--ink)}
.fc-foot{display:flex;align-items:center;gap:4px}
.fc-foot>:first-child{flex:1;min-width:0}
.fg-ws-switch,.fg-ws-acct{color:inherit;text-decoration:none}
.fg-ws-switch b{font-size:14px}
.fg-ws-pop.fc-switch[popover]{position:fixed;inset:46px auto auto 8px;margin:0;width:260px;max-height:calc(100dvh - 60px);overflow:auto}
.fg-ws-pop.fc-switch:not(:popover-open){display:none}
.fc-switch a{display:flex;align-items:center;gap:8px;min-height:32px;padding:0 8px;border-radius:var(--r2);color:inherit;text-decoration:none}
.fc-switch a:hover,.fc-switch a[aria-current]{background:var(--fill-2)}
.fc-switch a>:first-child{display:grid;flex:none;place-items:center;width:20px}
.fc-switch .fc-gap{margin-top:7px}
.fc-find{position:fixed;top:12vh;margin:0 auto;padding:0;overflow:hidden}
.fc-find::backdrop{background:var(--elev-scrim)}
.fc-find:not([open]){display:none}
.fc-find a{color:inherit;text-decoration:none}
.fc-find [hidden]{display:none}

.fc-sect{display:flex;flex-direction:column;gap:10px;min-width:0}
.fc-sect>header{display:flex;flex-wrap:wrap;align-items:center;column-gap:8px;min-height:24px}
.fc-sect h2{margin:0;font:600 14px/20px var(--ui)}
.fc-sect>header p{order:3;flex-basis:100%;margin:1px 0 0;color:var(--ink-2)}
.fc-more{display:inline-flex;align-items:center;gap:5px;color:var(--ink-2);text-decoration:none;white-space:nowrap}
.fc-more:hover{color:var(--ink)}
.fc-links{display:flex;flex-direction:column;align-items:flex-start;gap:6px}

.fc-list{display:flex;flex-direction:column;gap:1px;margin:0 -10px;padding:0;list-style:none}
.fc-line{display:flex;align-items:center;gap:12px;min-height:36px;padding:4px 10px;border-radius:var(--r2);color:inherit;text-decoration:none}
.fc-line:has(.fc-line-t>span){min-height:50px}
a.fc-line:hover{background:var(--fill-1)}
a.fc-line:focus-visible{outline:2px solid var(--ink);outline-offset:-2px}
.fc-mark{display:grid;flex:none;place-items:center;width:24px}
.fc-line-t{display:flex;flex:1;flex-direction:column;min-width:0}
.fc-line-t>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fc-line-t b{font-weight:500}
.fc-line-t>span,.fc-line-m{color:var(--ink-3);font-size:13px}
.fc-line-m{white-space:nowrap}
.fc-line-e{display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
.fc-done b{color:var(--ink-3)}

.fc-set{display:flex;align-items:center;gap:16px;min-height:48px;padding:6px 10px}
.fc-set>div:first-child{flex:1;min-width:0}
.fc-set b{font-weight:500}
.fc-set p{margin:0;color:var(--ink-3);font-size:13px}
.fc-set-c{display:inline-flex;flex:none;align-items:center;justify-content:flex-end;gap:8px;max-width:60%}
.fc-set-c form{display:inline-flex;align-items:center;gap:8px}
.fc-ask{display:flex;flex-direction:column;align-items:flex-start;gap:12px;max-width:520px}
.fc-ask>.fg-field{width:100%}
.fc-row{display:flex;align-items:center;gap:8px}
.fc-row>.fg-input{flex:1;min-width:0}
.fc-row>.fg-select{flex:none;width:auto}

.fc-page .fg-table-wrap{margin:0 -10px;border:0;border-radius:0;background:none;box-shadow:none}
.fc-page .fg-table th{height:30px;padding:0 10px;border:0;background:none;color:var(--ink-3);font-weight:400}
.fc-page .fg-table td{height:36px;padding:0 10px;border:0;vertical-align:middle}
.fc-page .fg-table td:first-child{border-radius:var(--r2) 0 0 var(--r2)}
.fc-page .fg-table td:last-child{border-radius:0 var(--r2) var(--r2) 0}
.fc-page .fg-table .fc-r{text-align:right;font-variant-numeric:tabular-nums}
.fc-page .fg-table tbody tr{position:relative}
.fc-page .fg-table tbody tr:has(.fc-open):hover td{background:var(--fill-1)}
.fc-open{color:inherit;font-weight:500;text-decoration:none}
.fc-open::after{content:"";position:absolute;inset:0;border-radius:var(--r2)}
.fc-open:focus-visible{outline:none}
.fc-open:focus-visible::after{outline:2px solid var(--ink);outline-offset:-2px}
.fc-cell{display:inline-flex;align-items:center;gap:10px;min-width:0;vertical-align:middle}
.fc-clip{display:block;max-width:44ch;overflow:hidden;color:var(--ink-3);text-overflow:ellipsis;white-space:nowrap}

.fc-clip-2{display:block;max-width:56ch;overflow:hidden;font-weight:400;text-overflow:ellipsis;white-space:nowrap}
.fc-facts{display:flex;flex-direction:column;gap:7px;margin:0;font-size:13px}
.fc-facts>div{display:flex;justify-content:space-between;gap:16px}
.fc-facts dt{color:var(--ink-2)}
.fc-facts dd{min-width:0;margin:0;overflow-wrap:anywhere;text-align:right}
.fc-copy [hidden],.fc-foot [hidden],[data-find-key][hidden]{display:none}
.fc-copy{display:inline-flex;align-items:center;gap:4px;min-width:0}
.fc-copy .fg-mono{overflow:hidden;text-overflow:ellipsis}
.fc-copy button[data-copied]{color:var(--ok)}

.fc-empty{display:flex;flex-direction:column;align-items:center;gap:4px;margin:auto;padding:56px 24px;text-align:center}
.fc-empty h2{margin:12px 0 0;font:700 16px/24px var(--px)}
.fc-empty p{max-width:44ch;margin:0 0 12px;color:var(--ink-2)}

.fc-status{display:flex;flex-wrap:wrap;align-items:center;gap:6px 20px;margin-bottom:-8px;color:var(--ink-2);font-size:13px}
.fc-two{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:32px;align-items:start}
.fc-figs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 -10px}
.fc-fig{display:flex;flex-direction:column;gap:4px;min-width:0;padding:8px 10px;border-radius:var(--r2);color:inherit;text-decoration:none}
a.fc-fig:hover{background:var(--fill-1)}
.fc-fig>span:not(.fg-spark){color:var(--ink-2);font-size:13px}
.fc-fig>b{font:600 22px/28px var(--ui);font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.fc-fig .fg-spark{margin-top:auto}
.fc-act{display:flex;flex-direction:column;gap:14px;margin:0;padding:0;font-size:13px;list-style:none}
.fc-act li{display:grid;grid-template-columns:20px minmax(0,1fr);gap:0 10px;align-items:start}
.fc-act b{font-weight:500}
.fc-act li>span{grid-column:2;color:var(--ink-3)}
.fc-hero{display:flex;align-items:center;gap:16px}
.fc-hero h2{margin:0;font:700 22px/28px var(--px)}
.fc-hero p{margin:0;color:var(--ink-2)}
.fc-count{display:inline-flex;align-items:center;gap:8px;color:var(--ink-3)}

.fc-apps{display:grid;grid-template-columns:repeat(auto-fill,minmax(256px,1fr));gap:12px}
.fc-app{display:grid;grid-template-columns:40px minmax(0,1fr);gap:0 12px;align-items:center;padding:14px;color:inherit;text-decoration:none}
.fc-app:hover{background:var(--fill-1)}
.fc-app b{font-weight:600}
.fc-app footer{display:flex;grid-column:1/-1;align-items:center;gap:8px;min-height:20px;margin-top:12px;color:var(--ink-2);font-size:13px}
.fc-app footer>:last-child:not(:first-child){margin-left:auto}

.fc-map{display:grid;grid-template-columns:minmax(0,1fr) 28px minmax(0,1.15fr) 28px minmax(0,1fr)}
.fc-map-c{display:flex;flex-direction:column;gap:8px;min-width:0}
.fc-map-c>h3{margin:0 0 2px;color:var(--ink-2);font:500 13px/20px var(--ui)}
.fc-arrow{align-self:center;justify-self:center;color:var(--ink-3)}
.fc-node{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px solid var(--line-2);border-radius:var(--r2);background:var(--surface);color:inherit;text-decoration:none}
a.fc-node:hover{border-color:var(--ink-3)}
a.fc-node:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
a.fc-node[aria-current]{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink)}
.fc-node>header{display:flex;align-items:center;gap:8px;min-width:0}
.fc-node>header b{overflow:hidden;font-weight:500;text-overflow:ellipsis}
.fc-node>header .fg-mono{overflow:hidden;font-size:13px;text-overflow:ellipsis}
.fc-bars{display:flex;flex-direction:column;gap:10px;padding:4px 0}
.fc-bars>div{display:grid;grid-template-columns:130px minmax(0,1fr) 64px;gap:12px;align-items:center;font-size:13px}
.fc-bars i{display:block;min-width:2px;height:8px;border-radius:2px;background:var(--ink)}
.fc-bars>div>span:last-child{color:var(--ink-2);text-align:right}

.fc-stats .fg-mtabs{grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin:0 -10px;border:0}
.fc-stats .fg-mtab{gap:3px;padding:10px;border:0;border-radius:var(--r2);text-decoration:none}
.fc-stats .fg-mtab[aria-current]{background:var(--fill-2);color:var(--ink)}
.fc-stats .fg-mtab::after{display:none}
.fc-stats .fg-mtabs-body{padding:20px 0 0}
.fc-stats .fg-plot-area>svg{width:100%}
.fc-stats .fg-plot path,.fc-stats .fg-plot line{vector-effect:non-scaling-stroke}
.fc-plot-days{position:absolute;inset:0;display:flex}
.fc-plot-days>i{flex:1}
.fc-plot-days>i:hover{background:color-mix(in srgb,var(--ink) 7%,transparent)}

.fc-phases{display:flex;flex-direction:column;margin:0 -10px}
.fc-phases .fg-build-phase>summary,.fc-phase-row{display:flex;align-items:center;gap:10px;min-height:34px;padding:0 10px;border-radius:var(--r2);list-style:none}
.fc-phases .fg-build-phase>summary{cursor:pointer}
.fc-phases .fg-build-phase>summary::-webkit-details-marker{display:none}
.fc-phases .fg-build-phase>summary:hover{background:var(--fill-1)}
.fc-phases .fg-build-phase>summary>.fg-icon,.fg-logs .fg-logs-line>.fg-icon{transition:rotate var(--t1)}
.fc-phases .fg-build-phase[open]>summary>.fg-icon,.fg-logs details[open]>.fg-logs-line>.fg-icon{rotate:90deg}
.fc-phases .fg-build-phase[data-state=declined]>summary{color:var(--bad)}
.fc-phases .fg-build-phase[data-state=todo]{color:var(--ink-3)}
.fc-phases .fg-log{margin:4px 10px 10px 34px}
.fc-found{margin:4px 10px 10px 34px;font-size:13px}

.fc-full{display:flex;flex:1;min-height:0;overflow:hidden}
.fg-logs.fc-logs{flex:1;grid-template-columns:212px minmax(0,1fr);max-width:none;height:100%;margin:0}
.fc-logs .fg-logs-side{padding:8px 14px 24px 24px;background:none}
.fc-logs .fg-logs-side b{color:var(--ink);font:600 13px/20px var(--ui);letter-spacing:0;text-transform:none}
.fc-logs .fg-logs-side a{display:flex;align-items:center;gap:8px;min-height:26px;margin:0 -8px;padding:0 8px;border-radius:var(--r2);color:var(--ink-2);text-decoration:none}
.fc-logs .fg-logs-side a:hover{background:var(--fill-1)}
.fc-logs .fg-logs-side a[aria-current]{background:var(--fill-2);color:var(--ink)}
.fc-logs .fg-logs-side a>.fg-mono{margin-left:auto}
.fc-logs .fg-logs-q,.fc-logs .fg-logs-hist,.fc-logs .fg-logs-row{border:0}
.fc-logs .fg-logs-chip a{display:grid;place-items:center;width:18px;height:18px;color:var(--ink-3)}
.fc-logs .fg-logs-bars>a{display:flex;align-items:flex-end;min-width:0;border-radius:1px}
.fc-logs .fg-logs-bars>a:hover,.fc-logs .fg-logs-bars>a:focus-visible{background:var(--fill-1);outline:none}
.fc-logs .fg-logs-bars>a[data-dim]{opacity:.35}
.fc-logs .fg-logs-bars>a>span{display:flex;flex-direction:column-reverse;width:100%;min-height:1px;overflow:hidden;border-radius:1px 1px 0 0}
.fc-logs .fg-logs-line{list-style:none}
.fc-logs .fg-logs-line::-webkit-details-marker{display:none}
.fc-logs details[open]>.fg-logs-line{background:var(--fill-1)}
.fc-logs .fg-logs-kv{padding-bottom:4px}
.fc-logs .fg-logs-kv>div{grid-template-columns:96px minmax(0,1fr)}
.fc-logs .fg-logs-kv dd{overflow-wrap:anywhere}
.fc-logs .fg-log{margin:0;border:0;border-radius:0}
.fc-logs .fc-older{display:flex;justify-content:center;padding:12px}
.fc-logs .fc-side-narrow{display:none}

.fc-duo{display:grid;grid-template-columns:minmax(400px,5fr) 7fr;min-height:100dvh}
.fc-left{display:flex;flex-direction:column;padding:0 40px 56px}
.fc-left>header{margin:0 -20px}
.fc-left .fc-form{max-width:376px;margin:auto}
.fc-form .fc-steps-foot .fc-end{margin-left:auto}
.fc-steps-foot{display:flex;align-items:center;gap:8px;min-height:32px;margin-top:2px}
.fc-right{display:grid;place-items:center;margin:8px 8px 8px 0;padding:40px;overflow:hidden;border-radius:var(--r3);background:var(--fill-2)}
.fc-win{width:100%;max-width:640px;overflow:hidden;border-radius:var(--r3);background:var(--surface);box-shadow:var(--elev-float)}
.fc-win>header{display:flex;align-items:flex-end;height:40px;padding:0 12px;background:var(--fill-2)}
.fc-tab{display:flex;align-items:center;gap:7px;max-width:240px;height:32px;padding:0 12px;overflow:hidden;border-radius:8px 8px 0 0;background:var(--surface);font-size:13px;white-space:nowrap}
.fc-url{padding:8px 14px;color:var(--ink-2);font:13px/20px var(--mono)}
.fc-win-b{display:flex;flex-direction:column;gap:20px;min-height:320px;padding:24px 28px 36px}
.fc-win-b h2{margin:0;font:700 20px/26px var(--px)}
.fc-win-apps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.fc-win-apps>span{display:flex;flex-direction:column;align-items:center;gap:8px;padding:14px 4px 10px;border-radius:var(--r2);background:var(--fill-1);font-size:13px}
.fc-win-apps>span[hidden]{display:none}
.fc-org{display:inline-grid;flex:none}
.fc-org>*{grid-area:1/1}
.fc-org img{display:block;border-radius:var(--r2);object-fit:cover}
.fc-org [hidden]{display:none}
.fc-iconrow{display:flex;align-items:center;gap:14px}
.fc-picks{margin:0 -10px}
.fc-pick{display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:var(--r2);cursor:pointer}
.fc-pick:hover{background:var(--fill-1)}
.fc-pick>span:nth-child(2){display:flex;flex:1;flex-direction:column}
.fc-pick b{font-weight:500}

@media (max-width:1080px){.fc-two{grid-template-columns:minmax(0,1fr)}}
@media (max-width:760px){
.fg-ws-app .fg-main>.fg-tb{padding:0 10px}
.fc-page{gap:26px;padding:14px 16px 56px}
.fc-crumbs-in{display:none}
.fc-back{display:grid;place-items:center;width:28px;height:28px;margin-right:4px;border-radius:8px;color:var(--ink-2)}
.fc-pills{margin-left:8px}
.fg-ws-app .fg-main>.fg-tb:has(.fc-pills>:nth-child(3)){align-items:flex-start;height:auto;padding-top:8px}
.fg-ws-crumbs:has(.fc-pills>:nth-child(3)){flex-wrap:wrap;row-gap:8px;padding-top:2px}
.fg-ws-crumbs>.fc-pills:has(>:nth-child(3)){flex-basis:100%;margin-left:-30px}
.fc-pills>a.fc-pill{flex:none;padding:0 8px}
.fc-line-t>*{overflow-wrap:anywhere;white-space:normal}
.fc-line:has(.fc-line-t>span) .fc-line-m{display:none}
.fc-line:has(.fc-copy){gap:8px}
.fc-line-e:has(.fc-copy){flex:0 1 auto;min-width:0}
.fc-set{flex-wrap:wrap;gap:8px}
.fc-set:not(.fc-set-s)>div:first-child{flex-basis:100%}
.fc-set-c{max-width:100%}
.fc-row{flex-wrap:wrap}
.fc-clip-2{white-space:normal;overflow-wrap:anywhere}
.fc-page .fg-table td:has(.fc-clip-2){white-space:normal}
.fc-figs{grid-template-columns:1fr 1fr}
.fc-stats .fg-mtab{padding:8px}
.fc-hero{flex-wrap:wrap}
.fc-hero>.fc-end{width:100%;margin-left:0}
.fc-map{grid-template-columns:minmax(0,1fr);gap:8px}
.fc-arrow{rotate:90deg}
.fc-bars>div{grid-template-columns:96px minmax(0,1fr) 56px}
.fc-page .fg-table .fc-wide-only{display:none}
.fg-logs.fc-logs{grid-template-columns:minmax(0,1fr)}
.fc-logs .fg-logs-side{display:none}
.fc-logs details.fc-side-narrow{display:block;flex:none;max-height:50dvh;padding:0 16px 8px;border:0}
.fc-side-narrow>summary{min-height:28px;color:var(--ink-2);cursor:pointer}
.fc-side-narrow section{margin:4px 0 12px}
.fc-logs .fg-logs-legend,.fc-logs .fc-app-of{display:none}
.fc-duo{grid-template-columns:minmax(0,1fr)}
.fc-right{display:none}
.fc-left{padding:0 20px 40px}
.fc-left>header{margin:0 -20px}
.fc-left .fc-form{margin:40px auto auto}
}
`;

/** A page of one column, before the console: signing in, an account, a device, an app to install. */
export const ARRIVAL_LAYOUT = `
.fc-arrive{display:grid;grid-template-rows:auto 1fr;min-height:100dvh}
.fc-arrive>header,.fc-left>header{display:flex;align-items:center;height:56px;padding:0 20px}
.fc-arrive>main{display:grid;place-items:center;padding:24px 24px 96px}
.fc-form{display:flex;flex-direction:column;gap:18px;width:100%;max-width:344px}
.fc-form form{display:flex;flex-direction:column;gap:18px;margin:0}
.fc-form h1{margin:0;text-wrap:balance;font:700 24px/30px var(--px)}
.fc-form-h p{margin:4px 0 0;color:var(--ink-2)}
.fc-form .fg-btn-lg{width:100%}
.fc-form .fg-auth-hint,.fc-form .fg-muted{margin:0;font-size:13px;text-align:left}
.fc-form details>summary{color:var(--ink-2);font-size:13px;cursor:pointer}
.fc-form details[open]>summary{margin-bottom:12px}
.fc-wide{max-width:640px}
@media (max-width:760px){.fc-arrive>main{place-items:start center;padding-top:40px}}
`;
