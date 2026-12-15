// The feed can lose rows *before* its normal render (policy revocation and
// history trimming). Capture geometry first. Never keep DOM or private text
// alive across a revocation, even while a finger or a details dialog is active.
export function createFeedLayout(board, feed, reader, empty, guardScroll, refreshPosition) {
  const stamps = new WeakMap();
  let anchor = null, hold = null, releaseSpace = null, reference = null;
  let pinRevision=0, pinRemainder=0, pinScroll=null;
  const gaps = new Set();
  const signature = row => JSON.stringify(row);
  const widthAnchor=trackTouchLayout(board,feed,reader,guardScroll,refreshPosition);

  function capture() {
    const top = board.getBoundingClientRect().top;
    const rows = Array.from(feed.children, node => {
      const rect = node.getBoundingClientRect();
      return {id:node.dataset.id, offset:rect.top - top, visible:rect.bottom > top + 1};
    }).filter(r => r.id);
    const first = rows.findIndex(r => r.visible);
    if (first < 0) return null;
    // scrollTop is rounded by some engines. Keep the original fractional
    // offset instead of accumulating that rounding error on every trim.
    const current = rows[first];
    if (reference?.id === current.id && board.scrollTop === reference.scroll &&
        Math.abs(current.offset - reference.offset) < 1.1) current.offset = reference.offset;
    // Fall back to a surviving neighbour if the first row itself disappears.
    return {rows:rows.slice(first).concat(rows.slice(0, first).reverse()), scroll:board.scrollTop};
  }

  function reserve() {
    if (releaseSpace || !feed.children.length) return;
    const height = feed.getBoundingClientRect().height;
    if (!height) return;
    const min = feed.style.minHeight;
    feed.style.minHeight = height + 'px';
    releaseSpace = () => { feed.style.minHeight = min; releaseSpace = null; };
  }

  function releaseHold(resume) {
    if (!hold) return;
    const old = hold;
    hold = null;
    empty.style.cssText = old.style;
    if (!resume || !old.restore) return;
    // Preserve the same dwell/idle remainder as before the gap. New rows are
    // still admitted by the reader's normal two-at-a-time clock.
    const elapsed = Math.max(0, Date.now() - old.since);
    reader.current = old.current;
    reader.rangeStart = old.rangeStart;
    reader.displayEnd = old.displayEnd;
    reader.deadline = old.deadline + elapsed;
    if (reader.paused && reader.idleUntil != null) reader.idleUntil += elapsed;
  }

  function cancelRestore() {
    anchor = reference = null;
    pinRevision++;
    pinScroll=null;
    if (hold) hold.restore = false;
  }
  for (const name of ['wheel','touchstart','pointerdown','keydown']) {
    board.addEventListener(name, cancelRestore, {capture:true, passive:true});
  }
  window.addEventListener('resize', cancelRestore);
  document.addEventListener('visibilitychange', cancelRestore);

  function stage(messages, {zoneChanged, resetPosition, waiting}) {
    const reset = resetPosition || zoneChanged;
    if (reset) {
      widthAnchor.reset();
      cancelRestore();
      releaseHold(false);
      releaseSpace?.();
      for (const gap of gaps) gap.remove();
      gaps.clear();
    }
    if (!reset && !hold && !anchor) anchor = capture();
    if (waiting && !reset && !messages.length && !hold && feed.children.length) {
      reserve();
      hold = {current:reader.current, rangeStart:reader.rangeStart, displayEnd:reader.displayEnd,
        since:Date.now(), deadline:reader.deadline, restore:true, style:empty.style.cssText};
      // Use the existing status element without adding to the scroll range.
      Object.assign(empty.style, {position:'absolute', left:'0', right:'0', pointerEvents:'none',
        top:(board.offsetTop + Math.max(0, (board.clientHeight - 120) / 2)) + 'px'});
    } else if (!waiting) releaseHold(!reset && messages.length > 0);
    const wanted = new Map(messages.map(row => [row.id, signature(row)]));
    const retired = [];
    for (const node of [...feed.children]) {
      if (gaps.has(node)) continue;
      if (wanted.has(node.dataset.id) && stamps.get(node) === wanted.get(node.dataset.id)) continue;
      if (!reset) reserve();
      retired.push([node, !reset && messages.length ? node.getBoundingClientRect().height : 0]);
    }
    // Between policy and paint the reader can still be scrolling. Retire
    // forbidden content synchronously, leaving only its space until draw().
    for (const [node,height] of retired) {
      if (!height) {node.remove(); continue;}
      const gap = document.createElement('div');
      gap.inert = true;
      gap.setAttribute('aria-hidden','true');
      Object.assign(gap.style,{height:height+'px',flex:'none',visibility:'hidden'});
      node.replaceWith(gap);
      gaps.add(gap);
    }
    return new Set(wanted.keys());
  }

  function draw(messages, card) {
    if (hold) return;
    if (gaps.size && (!anchor || board.scrollTop !== anchor.scroll)) anchor = capture();
    for (const gap of gaps) gap.remove();
    gaps.clear();
    const remaining = new Map(Array.from(feed.children, n => [n.dataset.id,n]));
    let cursor = feed.firstElementChild;
    for (const row of messages) {
      const stamp = signature(row);
      let node = remaining.get(row.id);
      if (!node || stamps.get(node) !== stamp) {
        node = card(row);
        stamps.set(node, stamp);
      } else remaining.delete(row.id);
      if (node !== cursor) feed.insertBefore(node, cursor);
      cursor = node.nextElementSibling;
    }
    for (const node of remaining.values()) node.remove();
    releaseSpace?.();
  }

  function restore() {
    if (hold || !anchor) return;
    const previous = anchor;
    anchor = null;
    const nodes = new Map(Array.from(feed.children,n => [n.dataset.id,n]));
    reference = null;
    for (const row of previous.rows) {
      const node = nodes.get(row.id);
      if (!node) continue;
      const change = node.getBoundingClientRect().top - board.getBoundingClientRect().top - row.offset;
      if (Number.isFinite(change) && Math.abs(change) > .5) {
        guardScroll();
        board.scrollTop += change;
      }
      reference = {id:row.id,offset:row.offset,scroll:board.scrollTop};
      break;
    }
  }

  // The independent pin history may reflow between two ordinary feed batches.
  // Keep the text at the same screen coordinate, including fractional zoom.
  // Waiting for the current render to finish also covers a pin and a feed
  // layout pass in the same task. A gesture or a retired row takes precedence.
  function resizePin(change) {
    const last=feed.lastElementChild, box=board.getBoundingClientRect();
    const revision=++pinRevision;
    if(hold||!last||box.bottom<=0||box.top>=innerHeight||
        board.scrollHeight<=board.clientHeight+2||board.scrollTop<=1){
      pinScroll=null;
      return change();
    }
    // The tail can change in the same batch as the pin. Anchor to a visible
    // surviving row instead, skipping placeholders for rows already retired.
    const kept=[...feed.children].find(node=>node.dataset.id&&node.getBoundingClientRect().bottom>box.top+1);
    if(!kept){pinScroll=null;return change();}
    const atEnd=board.scrollHeight-board.clientHeight-board.scrollTop<=2;
    const before=kept.getBoundingClientRect().top+
      (pinScroll===board.scrollTop?pinRemainder:0);
    change();
    queueMicrotask(()=>{
      if(hold||revision!==pinRevision||kept.parentNode!==feed)return;
      const diff=kept.getBoundingClientRect().top-before;
      if(Math.abs(diff)<.5){
        pinScroll=board.scrollTop;
        pinRemainder=-diff;
        return;
      }
      guardScroll();
      if(atEnd&&feed.lastElementChild===last){
        // fitCards aligns whole rows at the bottom. Keep that same bottom
        // inset across a pin-only resize without pushing the last row away.
        const available=board.scrollHeight-board.clientHeight-board.scrollTop;
        const pad=parseFloat(getComputedStyle(board).paddingBottom)||0;
        board.style.paddingBottom=Math.max(0,Math.min(board.clientHeight/4,pad+diff-available))+'px';
        board.scrollTop=board.scrollHeight;
      }else board.scrollTop+=diff;
      reference=null;
      pinScroll=board.scrollTop;
      const rounding=before-kept.getBoundingClientRect().top;
      pinRemainder=Math.abs(rounding)<1.2?rounding:0;
    });
  }

  return {stage, draw, restore, cancelRestore, resizePin, afterResize:widthAnchor.commit, get holding(){return !!hold;}};
}

// A folding screen can change the number of lines in every row before the
// first resize event arrives. Save IDs and coordinates at rest, never content.
// Height-only browser chrome, desktop resizing and pinch zoom are independent.
function trackTouchLayout(board,feed,reader,guardScroll,refreshPosition) {
  const touch=matchMedia('(max-width:1199px) and (pointer:coarse) and (hover:none)');
  const usable=()=>touch.matches&&!document.hidden&&(window.visualViewport?.scale??1)===1&&
    !document.querySelector('dialog[open],[aria-modal="true"]:not([hidden])');
  let width=innerWidth, point=null, sample=0, frame=0, dragging=false, cardsLast=false;
  // A new observation can replace the short-lived ID of the same pair.
  const cardKey=node=>node.dataset.pair?'pair:'+node.dataset.pair:node.dataset.id?'id:'+node.dataset.id:null;
  function remember(){
    sample=0;
    if(frame||innerWidth!==width||dragging)return;
    point=null;
    if(!usable())return;
    const b=board.getBoundingClientRect();
    const rows=[...feed.children], edge=Math.min(b.bottom-1,Math.max(0,b.top));
    const first=rows.find(n=>n.dataset.id&&n.getBoundingClientRect().top>=edge-1&&n.getBoundingClientRect().top<b.bottom)
      ??rows.find(n=>n.dataset.id&&n.getBoundingClientRect().bottom>b.top+1);
    const tail=reader.pendingCount===0&&board.scrollHeight-board.scrollTop-board.clientHeight<=2;
    point={id:first?.dataset.id, offset:(first?.getBoundingClientRect().top??b.top)-b.top,tail,
      latest:feed.lastElementChild?.dataset.id, boardTop:b.top, page:scrollY>1&&b.bottom>0&&b.top<innerHeight};
    // The feed and cards share one page on touch screens. Only one can
    // determine the outer scroll coordinate when switching columns.
    if(scrollY<=1||point.page&&!cardsLast)return;
    const list=document.querySelector('#basis-pane .bp-board');
    if(!list||list.getBoundingClientRect().top>innerHeight/2)return;
    const card=[...list.children].find(n=>cardKey(n)&&n.getBoundingClientRect().bottom>1);
    if(card){point.card=cardKey(card);point.cardTop=card.getBoundingClientRect().top;}
  }
  function schedule(){
    if(!sample&&!frame&&touch.matches)sample=requestAnimationFrame(remember);
  }
  function reset(){
    cancelAnimationFrame(frame);frame=0;point=null;width=innerWidth;schedule();
  }
  function restore(){
    frame=0;
    const saved=point;
    if(!saved||!usable()||dragging||innerWidth!==width)return reset();
    const row=saved.id&&[...feed.children].find(n=>n.dataset.id===saved.id);
    if(row){
      const atTail=saved.tail&&reader.pendingCount===0&&feed.lastElementChild.dataset.id===saved.latest;
      const dy=row.getBoundingClientRect().top-board.getBoundingClientRect().top-saved.offset;
      guardScroll();
      board.scrollTop=atTail?board.scrollHeight:board.scrollTop+dy;
      refreshPosition?.();
    }
    const target=saved.card?[...document.querySelectorAll('#basis-pane .bp-board > .bp-card')].find(n=>cardKey(n)===saved.card):
      saved.page&&row?board:null;
    if(target){
      const box=target.getBoundingClientRect();
      const top=Math.min(innerHeight-50,Math.max(50-box.height,saved.card?saved.cardTop:saved.boardTop));
      const delta=box.top-top;
      if(Math.abs(delta)>.5)window.scrollTo({top:scrollY+delta,left:scrollX,behavior:'instant'});
    }
    schedule();
  }
  function change(){
    if(width===innerWidth)return;
    width=innerWidth;
    if(!point||dragging||!usable())return reset();
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(restore);});
  }
  // Commit in the frame that recalculated line wraps and feed height.
  // The two-frame fallback covers orientation events without a feed resize.
  function commit(){
    if(!frame)return;
    cancelAnimationFrame(frame);
    restore();
  }
  const watch={passive:true,capture:true};
  function interrupt(event){
    if(!touch.matches&&!frame)return;
    if(event.type==='touchstart')dragging=true;
    cardsLast=!!event.target.closest?.('#basis-pane');
    reset();
  }
  function finish(event){dragging=!!event.touches?.length;schedule();}
  for(const type of ['pointerdown','touchstart','wheel','keydown'])window.addEventListener(type,interrupt,watch);
  for(const type of ['touchend','touchcancel'])window.addEventListener(type,finish,watch);
  for(const type of ['resize','orientationchange'])window.addEventListener(type,change);
  window.addEventListener('scroll',schedule,watch);
  document.addEventListener('close',schedule,true);
  document.addEventListener('visibilitychange',reset);
  const observer=new ResizeObserver(schedule);
  observer.observe(feed);observer.observe(board);
  return {reset,commit};
}
