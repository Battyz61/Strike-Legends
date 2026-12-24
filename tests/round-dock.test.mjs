import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
test('Mobile round dock mounts original header and timer, restores their positions across phases',()=>{
 const header={},hud={},transition={},progress={},moves=[];
 const shell={querySelector:s=>s==='.game-header'&&header.parentElement===shell?header:null,insertBefore(node,before){node.parentElement=this;moves.push([node,before]);}};
 const dock={querySelector:s=>s==='.game-header'&&header.parentElement===dock?header:null,appendChild(node){node.parentElement=this;moves.push([node]);}};
 const game={querySelector:s=>s==='.game-shell'?shell:null};
 header.parentElement=shell;hud.parentElement=shell;
 const ctx=vm.createContext({$:id=>({game,roundDock:dock,timerHud:hud,roundTransition:transition,livePlayerProgress:progress})[id]});
 vm.runInContext(html.slice(html.indexOf('function mountRoundDock()'),html.indexOf('function mountVoteDock()')),ctx);
 ctx.mountRoundDock();ctx.mountRoundDock();assert.equal(header.parentElement,dock);assert.equal(hud.parentElement,dock);
 ctx.clearRoundDock();ctx.clearRoundDock();assert.equal(header.parentElement,shell);assert.equal(hud.parentElement,shell);
 assert.deepEqual(moves,[[header],[hud],[header,transition],[hud,progress]]);
});
test('Round top dock is outside scroll container and has static timer with limited keyboard height',()=>{
 assert.match(html,/id="roundDock"><\/div><div class="game-shell">/);
 assert.match(html,/#game #roundDock\{flex:none/);
 assert.match(html,/#roundDock #timerHud\{position:static;inset:auto/);
 assert.match(html,/#roundDock:not\(:empty\)\+\.game-shell[^}]*scroll-padding-top:6px/);
 assert.match(html,/round-keyboard #roundDock \.game-header\{display:none\}/);
 assert.match(html,/Math.max\(top,bounds\?\.top\?\?top,strip\.bottom\)\+8/);
 assert.match(html,/if\(compact&&mobileGameScroller\(\)\)mountRoundDock\(\);else clearRoundDock\(\)/);
});
test('WebKit focus transfer is coalesced before reading the keyboard viewport',()=>{
 assert.match(html,/let frame=0,focusFrame=0,focusTransition=false,manualFieldScroll=false/);
 assert.match(html,/focusTransition&&game\.classList\.contains\('round-keyboard'\)/);
 assert.match(html,/focusFrame=requestAnimationFrame\(\(\)=>\{focusFrame=0;focusTransition=false;refreshKeyboardLayout\(\);\}\)/);
 assert.match(html,/answers\.addEventListener\('focusin',queueKeyboardFocus\)/);
 assert.match(html,/answers\.addEventListener\('focusout',queueKeyboardFocus\)/);
});

test('Manual wheel/touch scrolling cancels delayed focus correction until next input focus',()=>{
 assert.match(html,/if\(manualFieldScroll\)return/);
 assert.match(html,/function queueKeyboardFocus\(\)\{\s*manualFieldScroll=false/);
 assert.match(html,/function markManualRoundScroll\(\)\{[\s\S]*?manualFieldScroll=true;[\s\S]*?clearTimeout\(settleTimer\)/);
 assert.match(html,/addEventListener\('touchmove',markManualRoundScroll/);
 assert.match(html,/addEventListener\('wheel',markManualRoundScroll/);
});
