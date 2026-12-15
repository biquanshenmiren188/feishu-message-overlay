// The feed can lose rows *before* its normal render (policy revocation and
// history trimming). Capture geometry first. Never keep DOM or private text
// alive across a revocation, even while a finger or a details dialog is active.
export function createFeedLayout(board, feed, reader, empty, guardScroll) {
  const stamps = new WeakMap();
  let anchor = null, hold = null, releaseSpace = null, reference = null;
  let pinRevision=0, pinRemainder=0, pinScroll=null;
  const gaps = new Set();
  const signature = row => JSON.stringify(row);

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

  return {stage, draw, restore, cancelRestore, resizePin, get holding(){return !!hold;}};
}
