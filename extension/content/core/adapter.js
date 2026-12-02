/* Present4U – adapters over a reveal.js deck.
 *
 * RevealAdapter uses the global `Reveal` API (reveal.js 3–5 loaded via <script>).
 * DomAdapter drives decks where Reveal isn't global (ES-module setups) via the DOM and
 * synthetic keyboard events.
 *
 * Both expose the same interface. Navigation methods are synchronous and return whether the
 * current slide changed. 'slidechanged' is emitted only for navigation the adapter did NOT
 * initiate (i.e. the user moved), so the presenter can tell manual moves apart.
 */
(function (root) {
  'use strict';

  function createEmitter() {
    const map = new Map();
    return {
      on(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
        return () => map.get(type).delete(fn);
      },
      emit(type, data) {
        (map.get(type) || []).forEach((fn) => {
          try { fn(data); } catch (e) { console.error('[Present4U]', e); }
        });
      }
    };
  }

  /** Notes HTML for a slide element, mirroring Reveal.getSlideNotes. */
  function extractNotes(slide) {
    if (!slide) return '';
    if (slide.hasAttribute('data-notes')) return slide.getAttribute('data-notes') || '';
    const asides = slide.querySelectorAll('aside.notes');
    return Array.from(asides, (a) => a.innerHTML).join('\n');
  }

  /** Per-slide overrides via data-ap-* attributes and `lang` attributes. */
  function slideMeta(slide) {
    const meta = { lang: '', rate: null, pitch: null, skip: false, pause: null };
    if (!slide) return meta;
    const d = slide.dataset || {};
    const aside = slide.querySelector('aside.notes[lang]');
    meta.lang = d.apLang || (aside && aside.getAttribute('lang')) || slide.getAttribute('data-notes-lang') || slide.getAttribute('lang') || '';
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    meta.rate = num(d.apRate);
    meta.pitch = num(d.apPitch);
    meta.pause = num(d.apPause);
    meta.skip = 'apSkip' in d && d.apSkip !== 'false';
    return meta;
  }

  /** All leaf slides (no stacks) in reading order. */
  function leafSlides(doc) {
    const slidesEl = (doc || document).querySelector('.reveal .slides');
    if (!slidesEl) return [];
    const out = [];
    for (const h of slidesEl.querySelectorAll(':scope > section')) {
      const inner = h.querySelectorAll(':scope > section');
      if (inner.length) out.push(...inner);
      else out.push(h);
    }
    return out;
  }

  /* ------------------------------------------------------------------ */

  function RevealAdapter(Reveal) {
    const em = createEmitter();
    let expecting = false;
    const on = (Reveal.on || Reveal.addEventListener).bind(Reveal);
    const off = (Reveal.off || Reveal.removeEventListener).bind(Reveal);

    const onSlideChanged = (e) => {
      if (expecting) return; // our own navigation
      em.emit('slidechanged', { slide: e.currentSlide, manual: true });
    };
    on('slidechanged', onSlideChanged);

    function navigate(fn) {
      const before = Reveal.getCurrentSlide();
      expecting = true;
      try { fn(); } finally { expecting = false; }
      return Reveal.getCurrentSlide() !== before;
    }

    function routes() {
      return Reveal.availableRoutes ? Reveal.availableRoutes() : { left: true, right: true, up: true, down: true };
    }

    const api = {
      mode: 'api',
      on: em.on,
      getCurrentSlide: () => Reveal.getCurrentSlide(),
      getNotesHtml(slide) {
        slide = slide || Reveal.getCurrentSlide();
        if (typeof Reveal.getSlideNotes === 'function') {
          try { return Reveal.getSlideNotes(slide) || ''; } catch (_) { /* fall through */ }
        }
        return extractNotes(slide);
      },
      getMeta: (slide) => slideMeta(slide || Reveal.getCurrentSlide()),
      getSlideNumber() {
        return typeof Reveal.getSlidePastCount === 'function' ? Reveal.getSlidePastCount() + 1 : (Reveal.getIndices().h + 1);
      },
      getTotalSlides() {
        return typeof Reveal.getTotalSlides === 'function' ? Reveal.getTotalSlides() : document.querySelectorAll('.reveal .slides section:not(.stack)').length;
      },
      isLastSlide() {
        if (typeof Reveal.isLastSlide === 'function') return Reveal.isLastSlide();
        const r = routes();
        return !r.right && !r.down;
      },
      hasNextFragment() {
        const f = Reveal.availableFragments ? Reveal.availableFragments() : { next: false };
        return !!f.next;
      },
      nextFragment() {
        if (typeof Reveal.nextFragment !== 'function') return false;
        let shown = false;
        expecting = true;
        try { shown = !!Reveal.nextFragment(); } finally { expecting = false; }
        return shown;
      },
      showAllFragments() {
        let guard = 200;
        while (guard-- > 0 && api.hasNextFragment()) {
          if (!api.nextFragment()) break;
        }
      },
      nextSlide() {
        const r = routes();
        const { h, v } = Reveal.getIndices();
        return navigate(() => {
          if (r.down) Reveal.slide(h, (v || 0) + 1);
          else Reveal.slide(h + 1, 0);
        });
      },
      prevSlide() {
        const r = routes();
        const { h, v } = Reveal.getIndices();
        return navigate(() => {
          if (r.up && v > 0) Reveal.slide(h, v - 1);
          else if (h > 0) Reveal.slide(h - 1);
        });
      },
      firstSlide() {
        return navigate(() => Reveal.slide(0, 0));
      },
      getAllSlides() {
        if (typeof Reveal.getSlides === 'function') {
          try { return Reveal.getSlides().filter((el) => !el.classList.contains('stack')); } catch (_) { /* fall through */ }
        }
        return leafSlides(document);
      },
      peekNextSlide() {
        const all = api.getAllSlides();
        const i = all.indexOf(Reveal.getCurrentSlide());
        return i >= 0 && i + 1 < all.length ? all[i + 1] : null;
      },
      destroy() { try { off('slidechanged', onSlideChanged); } catch (_) { /* ignore */ } }
    };
    return api;
  }

  /* ------------------------------------------------------------------ */

  const KEY = { next: 78 /* N */, prev: 80 /* P */, home: 36 };

  function DomAdapter(doc) {
    doc = doc || document;
    const em = createEmitter();
    const slidesEl = doc.querySelector('.reveal .slides');

    function leaves() {
      const out = [];
      for (const h of slidesEl.querySelectorAll(':scope > section')) {
        const inner = h.querySelectorAll(':scope > section');
        if (inner.length) out.push(...inner);
        else out.push(h);
      }
      return out;
    }

    function current() {
      const h = slidesEl.querySelector(':scope > section.present');
      if (!h) return null;
      const inner = h.querySelectorAll(':scope > section');
      if (!inner.length) return h;
      return h.querySelector(':scope > section.present') || inner[0];
    }

    function pressKey(code, key) {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'keyCode', { get: () => code });
      Object.defineProperty(ev, 'which', { get: () => code });
      doc.dispatchEvent(ev);
    }

    function clickControl(selectors) {
      for (const sel of selectors) {
        const el = doc.querySelector(sel);
        if (el && !el.disabled && (el.classList.contains('enabled') || !el.closest('.controls'))) {
          el.click();
          return true;
        }
      }
      return false;
    }

    let last = current();
    let suppress = false;

    const observer = new MutationObserver(() => {
      const cur = current();
      if (cur && cur !== last) {
        last = cur;
        if (!suppress) em.emit('slidechanged', { slide: cur, manual: true });
      }
    });
    observer.observe(slidesEl, { subtree: true, attributes: true, attributeFilter: ['class'] });

    function navigate(fn) {
      const before = current();
      suppress = true;
      try { fn(); } finally {
        // MutationObserver callbacks are microtasks; release suppression after they run.
        const now = current();
        if (now !== before) last = now;
        Promise.resolve().then(() => { suppress = false; });
      }
      return current() !== before;
    }

    function visibleFragmentsPending(slide) {
      return slide ? Array.from(slide.querySelectorAll('.fragment')).some((f) => !f.classList.contains('visible')) : false;
    }

    const api = {
      mode: 'dom',
      on: em.on,
      getCurrentSlide: current,
      getNotesHtml: (slide) => extractNotes(slide || current()),
      getMeta: (slide) => slideMeta(slide || current()),
      getSlideNumber() { return leaves().indexOf(current()) + 1; },
      getTotalSlides() { return leaves().length; },
      isLastSlide() { const l = leaves(); return l[l.length - 1] === current(); },
      hasNextFragment() { return visibleFragmentsPending(current()); },
      nextFragment() {
        const slide = current();
        const before = slide.querySelectorAll('.fragment.visible').length;
        navigate(() => pressKey(KEY.next, 'n'));
        return current() === slide && slide.querySelectorAll('.fragment.visible').length > before;
      },
      showAllFragments() {
        let guard = 200;
        while (guard-- > 0 && api.hasNextFragment()) {
          if (!api.nextFragment()) break;
        }
      },
      nextSlide() {
        const start = current();
        // Step past any remaining fragments, then off the slide.
        let guard = 200;
        while (guard-- > 0 && current() === start) {
          const moved = navigate(() => pressKey(KEY.next, 'n'));
          if (moved) break;
          if (!visibleFragmentsPending(start)) {
            // Key handling may be disabled (keyboard: false) – try the on-screen controls.
            navigate(() => clickControl(['.reveal .controls .navigate-down', '.reveal .controls .navigate-right']));
            break;
          }
        }
        return current() !== start;
      },
      prevSlide() {
        const start = current();
        let guard = 200;
        while (guard-- > 0 && current() === start) {
          const before = start.querySelectorAll('.fragment.visible').length;
          const moved = navigate(() => pressKey(KEY.prev, 'p'));
          if (moved) break;
          if (start.querySelectorAll('.fragment.visible').length === before) {
            navigate(() => clickControl(['.reveal .controls .navigate-up', '.reveal .controls .navigate-left']));
            break;
          }
        }
        return current() !== start;
      },
      firstSlide() { return navigate(() => pressKey(KEY.home, 'Home')); },
      getAllSlides: () => leaves(),
      peekNextSlide() { const l = leaves(); const i = l.indexOf(current()); return i >= 0 && i + 1 < l.length ? l[i + 1] : null; },
      destroy() { observer.disconnect(); }
    };
    return api;
  }

  const apiExports = { RevealAdapter, DomAdapter, extractNotes, slideMeta, createEmitter, leafSlides };
  root.__present4u = root.__present4u || {};
  root.__present4u.adapter = apiExports;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiExports;
})(typeof globalThis !== 'undefined' ? globalThis : this);
