(function () {
  var PREFIX = 'servemedia:scroll:';

  function storageKey(el) {
    var id = el.getAttribute('data-scroll-key');
    if (!id) return '';
    if (id.indexOf('nav:') === 0) {
      return PREFIX + id;
    }
    var loc = location.pathname;
    if (id === 'library-main') loc += location.search;
    return PREFIX + loc + ':' + id;
  }

  var memory = {};
  var frozen = false;
  var leavePending = false;
  var restoring = false;
  var userUntil = 0;

  function markUser() {
    if (frozen) return;
    userUntil = Date.now() + 250;
  }

  function remember(key, top) {
    if (!key || !isFinite(top) || top < 0) return;
    memory[key] = top;
    try {
      sessionStorage.setItem(key, String(top));
    } catch (e) {}
  }

  function storedTop(el) {
    var key = storageKey(el);
    if (!key) return null;
    if (memory[key] != null) return memory[key];
    var raw;
    try {
      raw = sessionStorage.getItem(key);
    } catch (e) {
      return null;
    }
    if (raw == null || raw === '') return null;
    var top = parseInt(raw, 10);
    if (!isFinite(top) || top < 0) return null;
    memory[key] = top;
    return top;
  }

  function saveFromUser(el) {
    if (frozen || leavePending || restoring) return;
    if (Date.now() > userUntil) return;
    var key = storageKey(el);
    if (!key) return;
    var live = el.scrollTop;
    var known = memory[key];
    var max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (known != null && live + 1 < known && live >= max - 1) return;
    remember(key, live);
  }

  function captureForLeave() {
    var nodes = document.querySelectorAll('[data-scroll-key]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var key = storageKey(el);
      if (!key) continue;
      var live = el.scrollTop;
      var known = memory[key];
      var max = Math.max(0, el.scrollHeight - el.clientHeight);
      if (known != null && live + 1 < known && live >= max - 1) continue;
      remember(key, live);
    }
  }

  function freeze() {
    if (frozen) return;
    if (!leavePending) captureForLeave();
    leavePending = false;
    frozen = true;
  }

  function flushMemory() {
    for (var key in memory) remember(key, memory[key]);
  }

  function restore(el) {
    var top = storedTop(el);
    if (top == null) return;
    restoring = true;
    el.scrollTop = top;
    restoring = false;
  }

  function bind(el) {
    if (el.dataset.scrollBound === '1') return;
    el.dataset.scrollBound = '1';
    var ticking = false;
    el.addEventListener(
      'scroll',
      function () {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(function () {
          ticking = false;
          saveFromUser(el);
        });
      },
      { passive: true }
    );
  }

  function stopFinishedPolls() {
    var flags = document.querySelectorAll('.library-card-status [data-poll="0"]');
    for (var i = 0; i < flags.length; i++) {
      var status = flags[i].closest('.library-card-status');
      if (!status) continue;
      status.setAttribute('data-poll', '0');
      status.removeAttribute('hx-get');
      status.removeAttribute('hx-trigger');
    }
  }

  function posterSrc(img) {
    return img.getAttribute('src') || '';
  }

  function patchCollage(collage, wanted) {
    var imgs = collage.querySelectorAll('img');
    var same = imgs.length === wanted.length;
    for (var i = 0; same && i < imgs.length; i++) {
      if (posterSrc(imgs[i]) !== wanted[i]) same = false;
    }
    if (same) return;
    var pool = {};
    for (var k = 0; k < imgs.length; k++) {
      var src = posterSrc(imgs[k]);
      if (src && !pool[src]) pool[src] = imgs[k];
    }
    while (collage.firstChild) collage.removeChild(collage.firstChild);
    if (wanted.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'library-collage-empty muted';
      empty.textContent = 'No posters yet';
      collage.appendChild(empty);
      return;
    }
    for (var n = 0; n < wanted.length; n++) {
      var next = wanted[n];
      var img = pool[next];
      if (img) delete pool[next];
      else {
        img = document.createElement('img');
        img.alt = '';
        img.setAttribute('src', next);
      }
      collage.appendChild(img);
    }
  }

  function syncCollages() {
    var markers = document.querySelectorAll('.library-collage-next');
    for (var i = 0; i < markers.length; i++) {
      var card = markers[i].closest('article');
      if (!card) continue;
      var collage = card.querySelector('.library-collage');
      if (!collage) continue;
      var wanted = [];
      var nodes = markers[i].querySelectorAll('[data-poster]');
      for (var j = 0; j < nodes.length; j++) {
        var src = nodes[j].getAttribute('data-poster') || '';
        if (src) wanted.push(src);
      }
      patchCollage(collage, wanted);
    }
  }

  function scan() {
    stopFinishedPolls();
    syncCollages();
    var nodes = document.querySelectorAll('[data-scroll-key]');
    for (var i = 0; i < nodes.length; i++) {
      bind(nodes[i]);
      restore(nodes[i]);
    }
  }

  function closest(node, sel) {
    var el = node && node.nodeType === 1 ? node : node && node.parentElement;
    return el && el.closest ? el.closest(sel) : null;
  }

  function libraryPointerDown(e) {
    if (!e || e.button !== 0) return;
    var body = closest(e.target, '.library-main-body');
    if (!body) return;
    if (closest(e.target, 'a, button, input, select, textarea, label')) return;
    if (e.target === body) {
      var rect = body.getBoundingClientRect();
      if (e.clientX >= rect.left + body.clientWidth || e.clientY >= rect.top + body.clientHeight) return;
    }
    e.preventDefault();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scan);
  } else {
    scan();
  }
  document.addEventListener('htmx:afterSettle', scan);
  document.addEventListener('servemedia:layout', scan);
  document.addEventListener('wheel', markUser, { capture: true, passive: true });
  document.addEventListener('pointerdown', function (e) {
    markUser();
    if (e.button != null && e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!closest(e.target, 'a[href]')) return;
    captureForLeave();
    leavePending = true;
  }, true);
  document.addEventListener('pointerup', function () {
    if (!leavePending || frozen) return;
    setTimeout(function () {
      if (!frozen) leavePending = false;
    }, 0);
  }, true);
  document.addEventListener('pointercancel', function () {
    if (!frozen) leavePending = false;
  }, true);
  document.addEventListener('pointermove', function (e) {
    if (e.buttons || e.pointerType === 'touch') markUser();
  }, true);
  document.addEventListener('keydown', function (e) {
    markUser();
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (closest(e.target, 'a[href]')) freeze();
  }, true);
  document.addEventListener('click', function (e) {
    if (e.button != null && e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!closest(e.target, 'a[href]')) return;
    freeze();
  }, true);
  window.addEventListener('pagehide', function () {
    frozen = true;
    flushMemory();
  });
  window.addEventListener('pageshow', function () {
    frozen = false;
    leavePending = false;
    userUntil = 0;
    scan();
  });
  document.addEventListener('mousedown', libraryPointerDown, true);
})();

(function () {
  var STATE_PREFIX = 'servemedia:state:';
  var restored = {};

  function stateKey(el) {
    var id = el.getAttribute('data-page-state');
    if (!id) return '';
    return STATE_PREFIX + location.pathname + ':' + id;
  }

  function bindTabs(root) {
    if (root.dataset.pageStateBound === '1') return;
    root.dataset.pageStateBound = '1';
    var key = stateKey(root);
    root.querySelectorAll('.home-tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        try {
          sessionStorage.setItem(key, JSON.stringify({ tab: tab.id }));
        } catch (e) {}
      });
    });
  }

  function restoreTabs(root) {
    var key = stateKey(root);
    if (!key || restored[key]) return;
    restored[key] = true;
    var raw;
    try { raw = sessionStorage.getItem(key); } catch (e) { return; }
    if (!raw) return;
    var data;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (!data || !data.tab) return;
    var tab = document.getElementById(data.tab);
    if (!tab || !root.contains(tab)) return;
    root.querySelectorAll('.home-tab').forEach(function (item) {
      var on = item === tab;
      item.setAttribute('aria-selected', on ? 'true' : 'false');
      item.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll('.home-panel').forEach(function (panel) {
      panel.hidden = panel.id !== tab.getAttribute('aria-controls');
    });
  }

  function fieldValue(form, name) {
    var el = form.querySelector('[name="' + name + '"]');
    return el ? el.value : '';
  }

  function saveState(form) {
    var key = stateKey(form);
    if (!key) return;
    var data = {
      q: fieldValue(form, 'q'),
      sort: fieldValue(form, 'sort'),
    };
    try {
      sessionStorage.setItem(key, JSON.stringify(data));
    } catch (e) {}
  }

  function syncClearBtn(form) {
    var q = form.querySelector('[name="q"]');
    var btn = form.querySelector('.library-search-clear');
    if (!btn || !q) return;
    btn.hidden = !q.value;
  }

  function applyState(form, data) {
    var changed = false;
    var q = form.querySelector('[name="q"]');
    var sort = form.querySelector('[name="sort"]');
    if (q && data.q != null && q.value !== String(data.q)) {
      q.value = String(data.q);
      changed = true;
    }
    if (sort && data.sort != null && sort.value !== String(data.sort)) {
      sort.value = String(data.sort);
      changed = true;
    }
    syncClearBtn(form);
    return changed;
  }

  function refetchItems(form) {
    if (typeof htmx === 'undefined') return;
    var url = form.getAttribute('hx-get');
    if (!url) return;
    var params = new URLSearchParams();
    params.set('q', fieldValue(form, 'q'));
    params.set('sort', fieldValue(form, 'sort'));
    var path = fieldValue(form, 'path');
    if (path) params.set('path', path);
    var sep = url.indexOf('?') >= 0 ? '&' : '?';
    htmx.ajax('GET', url + sep + params.toString(), {
      target: '#items-live',
      swap: 'outerHTML',
    });
  }

  function bindForm(form) {
    if (form.dataset.pageStateBound === '1') return;
    form.dataset.pageStateBound = '1';

    form.addEventListener('input', function () {
      saveState(form);
      syncClearBtn(form);
    });
    form.addEventListener('change', function () {
      saveState(form);
      syncClearBtn(form);
    });

    var clearBtn = form.querySelector('.library-search-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', function (e) {
        e.preventDefault();
        var q = form.querySelector('[name="q"]');
        if (q) q.value = '';
        saveState(form);
        syncClearBtn(form);
        if (typeof htmx !== 'undefined') {
          htmx.trigger(form, 'change');
        }
      });
    }
  }

  function restoreOnce(form) {
    var key = stateKey(form);
    if (!key || restored[key]) return;
    restored[key] = true;

    var raw;
    try {
      raw = sessionStorage.getItem(key);
    } catch (e) {
      syncClearBtn(form);
      return;
    }
    if (!raw) {
      syncClearBtn(form);
      return;
    }

    var data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      syncClearBtn(form);
      return;
    }

    var changed = applyState(form, data);
    if (changed) {
      refetchItems(form);
    } else {
      syncClearBtn(form);
    }
  }

  function scanPageState() {
    var nodes = document.querySelectorAll('[data-page-state]');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].classList.contains('home-tabs')) {
        bindTabs(nodes[i]);
        restoreTabs(nodes[i]);
      } else {
        bindForm(nodes[i]);
        restoreOnce(nodes[i]);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanPageState);
  } else {
    scanPageState();
  }
  document.addEventListener('htmx:afterSettle', scanPageState);
})();

(function () {
  function matchHost() {
    var host = document.getElementById('match-modal-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'match-modal-host';
      document.body.appendChild(host);
    }
    return host;
  }

  document.addEventListener('click', function (e) {
    var bang = e.target.closest('.match-bang');
    if (!bang) return;
    e.preventDefault();
    e.stopPropagation();
    var id = bang.getAttribute('data-media-id');
    if (id && window.openMatchModal) openMatchModal(id);
  }, true);

  function showMatchDialogError(msg) {
    var el = document.getElementById('match-pick-error');
    if (!el) return false;
    el.textContent = msg || '';
    if (msg) {
      el.removeAttribute('hidden');
    } else {
      el.setAttribute('hidden', '');
    }
    return true;
  }

  function ensureMatchErrorDialog(msg) {
    var host = matchHost();
    if (!host) {
      console.error(msg);
      return;
    }
    host.innerHTML =
      '<dialog id="match-pick-dialog" class="modal match-dialog" open>' +
      '<form method="dialog" class="modal-form match-dialog-form">' +
      '<header class="modal-head"><h2>Choose match</h2>' +
      '<button type="button" class="btn-icon secondary" onclick="document.getElementById(\'match-pick-dialog\').close()" aria-label="Close">×</button></header>' +
      '<p id="match-pick-error" class="error"></p>' +
      '<footer class="modal-foot"><button type="button" class="secondary" onclick="document.getElementById(\'match-pick-dialog\').close()">Close</button></footer>' +
      '</form></dialog>';
    var dlg = document.getElementById('match-pick-dialog');
    showMatchDialogError(msg);
    if (dlg && dlg.showModal) {
      try {
        dlg.showModal();
      } catch (e) {}
    }
  }

  window.openMatchModal = function (id) {
    fetch('/hx/media/' + id + '/match', { credentials: 'same-origin' })
      .then(function (r) {
        return r.text().then(function (html) {
          if (!r.ok) {
            throw new Error(html || r.statusText);
          }
          return html;
        });
      })
      .then(function (html) {
        var host = matchHost();
        host.innerHTML = html;
        var dlg = document.getElementById('match-pick-dialog');
        if (dlg && dlg.showModal) {
          dlg.showModal();
        }
      })
      .catch(function (err) {
        ensureMatchErrorDialog(err.message || String(err));
      });
  };

  window.pickMatchCandidate = function (itemId, provider, id) {
    postMatchChoice(itemId, function (body) {
      body.set('provider', provider);
      body.set('id', id);
    });
  };

  window.skipMatchCandidate = function (itemId) {
    postMatchChoice(itemId, function (body) {
      body.set('skip', '1');
    });
  };

  function postMatchChoice(itemId, fill) {
    var dlg = document.getElementById('match-pick-dialog');
    if (dlg && dlg.classList.contains('is-busy')) return;
    function setBusy(on) {
      if (!dlg) return;
      dlg.classList.toggle('is-busy', on);
      if (on) {
        dlg.setAttribute('aria-busy', 'true');
      } else {
        dlg.removeAttribute('aria-busy');
      }
      var cands = dlg.querySelectorAll('.cand');
      for (var i = 0; i < cands.length; i++) {
        cands[i].disabled = on;
      }
      var skip = document.getElementById('match-skip');
      if (skip) skip.disabled = on;
    }
    showMatchDialogError('');
    setBusy(true);
    var body = new URLSearchParams();
    fill(body);
    fetch('/hx/media/' + itemId + '/match', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body,
    })
      .then(function (r) {
        if (r.ok) {
          var dlg = document.getElementById('match-pick-dialog');
          if (dlg && dlg.close) dlg.close();
          var live = document.getElementById('items-live');
          if (live && window.htmx) {
            var url = live.getAttribute('hx-get');
            if (url) {
              htmx.ajax('GET', url, {target: live, swap: 'outerHTML', source: document.querySelector('.library-toolbar') || live});
              return;
            }
          }
          location.reload();
          return;
        }
        return r.text().then(function (t) {
          setBusy(false);
          if (!showMatchDialogError(t || r.statusText)) {
            console.error(t || r.statusText);
          }
        });
      })
      .catch(function (err) {
        setBusy(false);
        var msg = err.message || String(err);
        if (!showMatchDialogError(msg)) {
          console.error(msg);
        }
      });
  };

  function afterEntryScanPanel(root) {
    var el = root;
    if (!el || !el.classList) return;
    if (!el.classList.contains('job-progress')) {
      el = el.querySelector ? el.querySelector('.job-progress') : null;
    }
    if (!el) return;
    var mediaId = el.getAttribute('data-media-id');
    if (el.getAttribute('data-need-pick') === '1' && mediaId) {
      var fetchDlg = document.getElementById('fetch-modal');
      if (fetchDlg && fetchDlg.close) fetchDlg.close();
      if (window.openMatchModal) openMatchModal(mediaId);
      return;
    }
    if (el.getAttribute('data-scan-reload') === '1') {
      location.reload();
    }
  }

  function fitMiddle(el) {
    var full = el.getAttribute('data-mid') || '';
    el.textContent = full;
    if (!full || el.clientWidth <= 0 || el.scrollWidth <= el.clientWidth + 1) return;
    var ell = '\u2026';
    var lo = 1;
    var hi = full.length;
    var best = ell;
    while (lo <= hi) {
      var n = (lo + hi) >> 1;
      var left = Math.ceil(n / 2);
      var right = n - left;
      var text = full.slice(0, left) + ell + (right ? full.slice(full.length - right) : '');
      el.textContent = text;
      if (el.scrollWidth <= el.clientWidth + 1) {
        best = text;
        lo = n + 1;
      } else {
        hi = n - 1;
      }
    }
    el.textContent = best;
  }

  function fitMiddleTitles(root) {
    var sel = '.scan-title';
    var scope = root && root.querySelectorAll ? root : document;
    if (scope.matches && scope.matches(sel)) fitMiddle(scope);
    var nodes = scope.querySelectorAll(sel);
    for (var i = 0; i < nodes.length; i++) fitMiddle(nodes[i]);
  }

  document.addEventListener('htmx:afterSwap', function (e) {
    afterEntryScanPanel(e.detail && e.detail.elt);
    fitMiddleTitles(e.detail && e.detail.elt);
  });
  document.addEventListener('DOMContentLoaded', function () { fitMiddleTitles(document); });
  window.addEventListener('resize', function () { fitMiddleTitles(document); });
})();

(function () {
  var PLACEHOLDER = '/static/placeholder.svg';
  var imageState = {
    wrap: null,
    url: '',
    generateUrl: '',
    pageImg: null,
    originalSrc: '',
    hasOriginal: false,
    file: null,
    removing: false,
    objectUrl: ''
  };

  function isPlaceholder(src) {
    return !src || src.indexOf('placeholder.svg') !== -1;
  }

  function editDlg() {
    return document.getElementById('edit-modal');
  }

  function revokeImageObject() {
    if (imageState.objectUrl) {
      URL.revokeObjectURL(imageState.objectUrl);
      imageState.objectUrl = '';
    }
  }

  function resetImageStaging() {
    revokeImageObject();
    imageState.file = null;
    imageState.removing = false;
    var file = document.getElementById('edit-image-file');
    if (file) file.value = '';
  }

  function setImagePreview(src) {
    var img = document.getElementById('edit-image-preview');
    if (img) img.src = src || PLACEHOLDER;
  }

  function syncImageButtons() {
    var can = !!imageState.url;
    var dirty = !!(imageState.file || imageState.removing);
    var discard = document.getElementById('edit-image-discard');
    var save = document.getElementById('edit-image-save');
    var remove = document.getElementById('edit-image-remove');
    var upload = document.getElementById('edit-image-upload');
    var generate = document.getElementById('edit-image-generate');
    var note = document.getElementById('edit-image-note');
    if (upload) upload.disabled = !can;
    if (generate) {
      generate.hidden = !imageState.generateUrl;
      generate.disabled = !can || !imageState.generateUrl;
    }
    if (discard) discard.disabled = !can || !dirty;
    if (save) save.disabled = !can || !dirty;
    if (remove) remove.disabled = !can || imageState.removing || (!imageState.hasOriginal && !imageState.file);
    if (note) note.hidden = can;
  }

  function showTab(name) {
    var tabs = document.querySelectorAll('[data-edit-tab]');
    var panels = document.querySelectorAll('[data-edit-panel]');
    var i;
    for (i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-edit-tab') === name;
      tabs[i].classList.toggle('active', on);
      if (on) tabs[i].setAttribute('aria-current', 'page');
      else tabs[i].removeAttribute('aria-current');
    }
    for (i = 0; i < panels.length; i++) {
      panels[i].hidden = panels[i].getAttribute('data-edit-panel') !== name;
    }
  }

  function setTextEnabled(on) {
    var title = document.getElementById('edit-text-title');
    var plot = document.getElementById('edit-text-plot');
    var save = document.getElementById('edit-text-save');
    var note = document.getElementById('edit-text-note');
    if (title) title.disabled = !on;
    if (plot) plot.disabled = !on;
    if (save) save.disabled = !on;
    if (note) note.hidden = on;
  }

  function fillText() {
    var wrap = imageState.wrap;
    var title = document.getElementById('edit-text-title');
    var plot = document.getElementById('edit-text-plot');
    var err = document.getElementById('edit-text-error');
    var url = wrap ? (wrap.getAttribute('data-edit-url') || '') : '';
    if (title) title.value = wrap ? (wrap.getAttribute('data-edit-title') || '') : '';
    if (plot) plot.value = wrap ? (wrap.getAttribute('data-edit-plot') || '') : '';
    if (err) {
      err.hidden = true;
      err.textContent = '';
    }
    setTextEnabled(!!url);
  }

  function applyText(title, plot) {
    var wrap = imageState.wrap;
    if (!wrap) return;
    wrap.setAttribute('data-edit-title', title);
    wrap.setAttribute('data-edit-plot', plot);
    var hero = wrap.closest('.folder-hero');
    if (hero) {
      var h1 = hero.querySelector('h1');
      if (h1) h1.textContent = title;
      var plotEl = hero.querySelector('p.plot');
      var heroPlot = String(plot || '').replace(/^\s+|\s+$/g, '');
      if (!plotEl && heroPlot) {
        var meta = hero.querySelector('.media-meta');
        if (meta) {
          plotEl = document.createElement('p');
          plotEl.className = 'plot';
          meta.appendChild(plotEl);
        }
      }
      if (plotEl) {
        if (!heroPlot) {
          plotEl.textContent = 'No synopsis';
          plotEl.classList.add('is-empty');
        } else {
          plotEl.textContent = plot;
          plotEl.classList.remove('is-empty');
        }
      }
    }
    var card = wrap.closest('.file-card');
    if (!card) return;
    var heading = card.querySelector('.file-card-title');
    if (heading) heading.textContent = title;
    var cardPlot = card.querySelector('.file-card-plot');
    var trimmed = String(plot || '').replace(/^\s+|\s+$/g, '');
    if (!trimmed) {
      if (cardPlot) cardPlot.remove();
      return;
    }
    if (cardPlot) {
      cardPlot.textContent = plot;
      return;
    }
    var body = card.querySelector('.file-card-body');
    if (!body) return;
    var el = document.createElement('p');
    el.className = 'file-card-plot';
    el.textContent = plot;
    var facts = body.querySelector('.file-facts');
    if (facts) body.insertBefore(el, facts);
    else body.appendChild(el);
  }

  function commitImage(src) {
    var next = src || PLACEHOLDER;
    if (imageState.pageImg) {
      imageState.pageImg.src = next;
      imageState.pageImg.setAttribute('src', next);
    }
    imageState.originalSrc = next;
    imageState.hasOriginal = !isPlaceholder(next);
    resetImageStaging();
    setImagePreview(imageState.hasOriginal ? imageState.originalSrc : PLACEHOLDER);
    syncImageButtons();
  }

  function closeEdit() {
    resetImageStaging();
    setImagePreview(imageState.hasOriginal ? imageState.originalSrc : PLACEHOLDER);
    syncImageButtons();
    fillText();
    var dlg = editDlg();
    if (dlg && dlg.close) dlg.close();
  }

  function openEditModal(wrap) {
    if (!wrap) return;
    var dlg = editDlg();
    if (!dlg) return;
    imageState.wrap = wrap;
    imageState.url = wrap.getAttribute('data-upload-url') || '';
    imageState.generateUrl = wrap.getAttribute('data-generate-url') || '';
    imageState.pageImg = wrap.querySelector('img.poster') || wrap.querySelector('img');
    imageState.originalSrc = imageState.pageImg ? (imageState.pageImg.getAttribute('src') || '') : '';
    imageState.hasOriginal = !isPlaceholder(imageState.originalSrc);
    resetImageStaging();
    setImagePreview(imageState.hasOriginal ? imageState.originalSrc : PLACEHOLDER);
    syncImageButtons();
    fillText();
    showTab('image');
    if (dlg.showModal) dlg.showModal();
  }

  function saveText(e) {
    if (e) e.preventDefault();
    var wrap = imageState.wrap;
    var url = wrap ? (wrap.getAttribute('data-edit-url') || '') : '';
    if (!url) return;
    var titleEl = document.getElementById('edit-text-title');
    var plotEl = document.getElementById('edit-text-plot');
    var errEl = document.getElementById('edit-text-error');
    var title = titleEl ? titleEl.value : '';
    var plot = plotEl ? plotEl.value : '';
    if (!String(title).replace(/^\s+|\s+$/g, '')) {
      if (errEl) {
        errEl.textContent = 'Title is required';
        errEl.hidden = false;
      }
      return;
    }
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
    var body = new URLSearchParams();
    body.set('title', title);
    body.set('plot', plot);
    var save = document.getElementById('edit-text-save');
    if (save) save.disabled = true;
    fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || r.statusText);
        return j;
      }, function () {
        if (!r.ok) throw new Error(r.statusText);
        return {};
      });
    }).then(function (j) {
      var nextTitle = (j && j.title != null) ? String(j.title) : title;
      var nextPlot = (j && j.plot != null) ? String(j.plot) : plot;
      applyText(nextTitle, nextPlot);
      if (titleEl) titleEl.value = nextTitle;
      if (plotEl) plotEl.value = nextPlot;
    }).catch(function (err) {
      if (errEl) {
        errEl.textContent = err.message || String(err);
        errEl.hidden = false;
      }
    }).then(function () {
      if (save) save.disabled = false;
    });
  }

  function saveImage() {
    if (!imageState.url) return;
    if (imageState.removing) {
      fetch(imageState.url, { method: 'DELETE', credentials: 'same-origin' })
        .then(function (r) {
          return r.json().then(function (j) {
            if (!r.ok) throw new Error((j && j.error) || r.statusText);
            return j;
          });
        })
        .then(function (j) {
          commitImage((j && j.src) || PLACEHOLDER);
        })
        .catch(function (err) {
          alert(err.message || String(err));
        });
      return;
    }
    if (!imageState.file) return;
    var fd = new FormData();
    fd.append('file', imageState.file);
    fetch(imageState.url, { method: 'POST', credentials: 'same-origin', body: fd })
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error((j && j.error) || r.statusText);
          return j;
        });
      })
      .then(function (j) {
        commitImage((j && j.src) || PLACEHOLDER);
      })
      .catch(function (err) {
        alert(err.message || String(err));
      });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-role="edit-modal"]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    openEditModal(btn.closest('.poster-wrap'));
  }, true);

  document.addEventListener('DOMContentLoaded', function () {
    var dlg = editDlg();
    if (!dlg) return;
    var file = document.getElementById('edit-image-file');
    var upload = document.getElementById('edit-image-upload');
    var generate = document.getElementById('edit-image-generate');
    var discard = document.getElementById('edit-image-discard');
    var save = document.getElementById('edit-image-save');
    var remove = document.getElementById('edit-image-remove');
    var closeBtn = document.getElementById('edit-modal-close');
    var textForm = document.getElementById('edit-text-form');
    var tabs = document.querySelectorAll('[data-edit-tab]');
    var i;

    for (i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () {
        showTab(this.getAttribute('data-edit-tab'));
      });
    }
    if (upload) {
      upload.addEventListener('click', function () {
        if (file && !upload.disabled) file.click();
      });
    }
    if (generate) {
      generate.addEventListener('click', function () {
        if (!imageState.generateUrl || generate.disabled) return;
        generate.disabled = true;
        fetch(imageState.generateUrl, { method: 'POST', credentials: 'same-origin' })
          .then(function (r) {
            if (!r.ok) {
              return r.text().then(function (t) {
                throw new Error(t || r.statusText);
              });
            }
            return r.blob();
          })
          .then(function (blob) {
            revokeImageObject();
            imageState.file = new File([blob], 'still.jpg', { type: blob.type || 'image/jpeg' });
            imageState.removing = false;
            imageState.objectUrl = URL.createObjectURL(imageState.file);
            setImagePreview(imageState.objectUrl);
            syncImageButtons();
          })
          .catch(function (err) {
            alert(err.message || String(err));
            syncImageButtons();
          });
      });
    }
    if (file) {
      file.addEventListener('change', function () {
        if (!file.files || !file.files[0]) return;
        revokeImageObject();
        imageState.file = file.files[0];
        imageState.removing = false;
        imageState.objectUrl = URL.createObjectURL(imageState.file);
        setImagePreview(imageState.objectUrl);
        syncImageButtons();
      });
    }
    if (discard) {
      discard.addEventListener('click', function () {
        resetImageStaging();
        setImagePreview(imageState.hasOriginal ? imageState.originalSrc : PLACEHOLDER);
        syncImageButtons();
      });
    }
    if (remove) {
      remove.addEventListener('click', function () {
        resetImageStaging();
        imageState.removing = true;
        setImagePreview(PLACEHOLDER);
        syncImageButtons();
      });
    }
    if (save) save.addEventListener('click', saveImage);
    if (textForm) textForm.addEventListener('submit', saveText);
    if (closeBtn) closeBtn.addEventListener('click', closeEdit);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg) closeEdit();
    });
    dlg.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeEdit();
    });
  });
})();

(function () {
  var restoreFocus = null;

  function isField(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select';
  }

  function selectionIn(target) {
    var sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount < 1) return false;
    var node = sel.anchorNode;
    if (node && node.nodeType === 3) node = node.parentElement;
    return !!(target && node && target.contains && target.contains(node));
  }

  function openDialog() {
    return document.querySelector('dialog[open]');
  }

  function focusKey(el) {
    if (!el || !el.getAttribute) return '';
    if (el.id) return '#' + el.id;
    var href = el.getAttribute('href');
    if (href) return 'a[href="' + href.replace(/"/g, '') + '"]';
    var mid = el.getAttribute('data-media-id');
    if (mid) return '[data-media-id="' + mid + '"]';
    var sk = el.getAttribute('data-scroll-key');
    if (sk) return '[data-scroll-key="' + sk.replace(/"/g, '') + '"]';
    var al = el.getAttribute('aria-label');
    if (al) return '[aria-label="' + al.replace(/"/g, '') + '"]';
    return '';
  }

  var confirmRequest = null;
  var confirmDialog = document.getElementById('confirm-dialog');
  if (confirmDialog) {
    confirmDialog.addEventListener('close', function () {
      var go = confirmRequest;
      confirmRequest = null;
      if (confirmDialog.returnValue === 'ok' && typeof go === 'function') go(true);
    });
  }
  document.addEventListener('htmx:confirm', function (e) {
    var q = e.detail && e.detail.question;
    var text = document.getElementById('confirm-dialog-text');
    if (!q || !confirmDialog || !text || !e.detail || typeof e.detail.issueRequest !== 'function') return;
    e.preventDefault();
    text.textContent = q;
    confirmRequest = e.detail.issueRequest;
    confirmDialog.returnValue = '';
    if (confirmDialog.open) return;
    try {
      confirmDialog.showModal();
    } catch (err) {
      confirmDialog.show();
    }
  });

  // htmx fires beforeSwap on the swap target. Remember the element that sent
  // the request so a scan dialog can update the library card behind it.
  var requestSource = new WeakMap();
  document.addEventListener('htmx:beforeRequest', function (e) {
    var xhr = e.detail && e.detail.xhr;
    var src = e.detail && e.detail.elt;
    if (xhr && src) requestSource.set(xhr, src);
  });

  function responseHTML(detail) {
    if (!detail) return '';
    if (typeof detail.serverResponse === 'string') return detail.serverResponse;
    return (detail.xhr && detail.xhr.responseText) || '';
  }

  function reusePoster(cur, next) {
    var a = cur.querySelector('img.poster');
    var b = next.querySelector('img.poster');
    if (!a || !b) return;
    if (a.getAttribute('src') === b.getAttribute('src')) b.replaceWith(a);
  }

  function syncKeyed(parent, curNodes, nextNodes, before) {
    var byKey = {};
    for (var i = 0; i < curNodes.length; i++) {
      var key = curNodes[i].getAttribute('href') || '';
      if (key) byKey[key] = curNodes[i];
    }
    var used = {};
    var ordered = [];
    for (var j = 0; j < nextNodes.length; j++) {
      var incoming = nextNodes[j];
      var href = incoming.getAttribute('href') || '';
      var existing = href && byKey[href];
      if (existing && !used[href]) {
        used[href] = true;
        if (existing.outerHTML !== incoming.outerHTML) {
          reusePoster(existing, incoming);
          existing.replaceWith(incoming);
          ordered.push(incoming);
        } else {
          ordered.push(existing);
        }
      } else {
        ordered.push(incoming);
      }
    }
    for (var name in byKey) {
      if (!used[name]) byKey[name].remove();
    }
    for (var n = 0; n < ordered.length; n++) {
      parent.insertBefore(ordered[n], before || null);
    }
  }

  function directCards(root) {
    var out = [];
    if (!root) return out;
    var kids = root.children;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains('card')) out.push(kids[i]);
    }
    return out;
  }

  // patchItemsLive updates the open library grid from a poll without replacing
  // cards whose poster is already on screen. Returns false when the response
  // is not a grid, so the caller can fall back to a full swap.
  function patchItemsLive(current, html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var next = doc.getElementById('items-live');
    if (!next) return false;
    var trig = next.getAttribute('hx-trigger');
    var prev = current.getAttribute('hx-trigger');
    if (trig) current.setAttribute('hx-trigger', trig);
    else current.removeAttribute('hx-trigger');
    if (trig !== prev && window.htmx && typeof htmx.process === 'function') htmx.process(current);

    var count = doc.getElementById('library-count');
    var liveCount = document.getElementById('library-count');
    if (count && liveCount && liveCount.textContent !== count.textContent) {
      liveCount.textContent = count.textContent;
    }

    var nextHero = next.querySelector('.folder-hero');
    var curHero = current.querySelector('.folder-hero');
    if (nextHero && curHero) {
      if (curHero.outerHTML !== nextHero.outerHTML) {
        reusePoster(curHero, nextHero);
        curHero.replaceWith(nextHero);
      }
    } else if (nextHero && !curHero) {
      current.insertBefore(nextHero, current.firstChild);
    } else if (!nextHero && curHero) {
      curHero.remove();
    }

    var curGrid = current.querySelector('#items');
    var nextGrid = next.querySelector('#items');
    if (!curGrid || !nextGrid) return true;
    var curList = curGrid.querySelector('.file-list');
    var nextList = nextGrid.querySelector('.file-list');
    syncKeyed(curGrid, directCards(curGrid), directCards(nextGrid), curList || curGrid.querySelector('p.muted'));
    curList = curGrid.querySelector('.file-list');
    if (nextList) {
      if (!curList) {
        curGrid.appendChild(nextList);
      } else {
        syncKeyed(curList, curList.querySelectorAll('a.file-card'), nextList.querySelectorAll('a.file-card'), null);
      }
    } else if (curList) {
      curList.remove();
    }
    var curEmpty = curGrid.querySelector(':scope > p.muted');
    var nextEmpty = nextGrid.querySelector(':scope > p.muted');
    if (nextEmpty) {
      if (!curEmpty) curGrid.appendChild(nextEmpty);
      else if (curEmpty.textContent !== nextEmpty.textContent) curEmpty.textContent = nextEmpty.textContent;
    } else if (curEmpty) {
      curEmpty.remove();
    }
    squareCols();
    return true;
  }

  function remPx() {
    return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  }

  function gapPx(el, fallback) {
    if (!el) return fallback;
    var g = parseFloat(getComputedStyle(el).columnGap);
    return isFinite(g) ? g : fallback;
  }

  function contentWidth(el) {
    if (!el) return 0;
    var cs = getComputedStyle(el);
    var padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    return Math.max(0, el.clientWidth - padX);
  }

  function spaceOf(el) {
    if (!el) return { w: 0, h: 0 };
    var cs = getComputedStyle(el);
    var padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    var padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    var w = el.clientWidth - padX;
    var gutter = cs.scrollbarGutter || '';
    if (gutter.indexOf('stable') === -1 && el.scrollHeight > el.clientHeight + 1) {
      var borders = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      w += Math.max(0, el.offsetWidth - el.clientWidth - borders);
    }
    return { w: Math.max(0, w), h: Math.max(0, el.clientHeight - padY) };
  }

  function librarySpace(grid) {
    var body = grid.closest('.library-main-body');
    if (!body) return spaceOf(grid.parentElement || grid);
    var box = spaceOf(body);
    var hero = body.querySelector(':scope > .folder-hero');
    if (hero) {
      var hs = getComputedStyle(hero);
      box.h -= hero.offsetHeight + (parseFloat(hs.marginTop) || 0) + (parseFloat(hs.marginBottom) || 0);
      if (box.h < 0) box.h = 0;
    }
    return box;
  }

  // Pick the column count whose block fills the card's width and height by a similar
  // amount, and covers as much of the card as it can. A block taller than the card scrolls.
  function chooseCols(n, availW, availH, minW, maxW, tileH, gap) {
    if (n < 1 || !(availW > 0) || !(minW > 0)) return 1;
    if (!(tileH > 0)) tileH = minW;
    var best = null;
    for (var c = 1; c <= n; c++) {
      if (c * minW + (c - 1) * gap > availW + 1) break;
      var rows = Math.ceil(n / c);
      var share = (availW - (c - 1) * gap) / c;
      var tileW = Math.max(minW, Math.min(maxW, share));
      var blockW = c * tileW + (c - 1) * gap;
      var blockH = rows * tileH + Math.max(0, rows - 1) * gap;
      var fillW = blockW / availW;
      var fillH = availH > 0 ? blockH / availH : fillW;
      var score = fillScore(fillW, fillH);
      if (!best || score < best.score) best = { c: c, rows: rows, score: score };
    }
    if (!best) return 1;
    if (best.rows > 1 && n % best.rows === 0) {
      var exact = n / best.rows;
      if (exact < best.c) best.c = exact;
    }
    return best.c;
  }

  function fillScore(fillW, fillH) {
    var imbalance = Math.abs(Math.log(Math.max(fillW, 1e-6) / Math.max(fillH, 1e-6)));
    return imbalance + Math.max(0, 1 - fillW) + Math.max(0, 1 - fillH);
  }

  function lineBox(el) {
    if (!el) return 0;
    var cs = getComputedStyle(el);
    var font = parseFloat(cs.fontSize) || 0;
    var line = parseFloat(cs.lineHeight);
    if (!(line > 0)) line = font * 1.2;
    return line + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
  }

  function titleCardHeight(width) {
    var r = remPx();
    var border = 2;
    var pad = 1.3 * r;
    var inner = Math.max(0, width - border - pad);
    return border + pad + inner * 1.5 + 4 + 0.4 * r + 1.2 * 0.9 * r * 3;
  }

  function posterTileHeight(track, card) {
    var ratio = 3 / 2;
    var img = card && card.querySelector('img, .poster');
    if (img) {
      var ar = getComputedStyle(img).aspectRatio || '';
      var bits = ar.split('/');
      if (bits.length === 2) {
        var aw = parseFloat(bits[0]);
        var ah = parseFloat(bits[1]);
        if (aw > 0 && ah > 0) ratio = ah / aw;
      } else {
        var n = parseFloat(ar);
        if (n > 0) ratio = 1 / n;
      }
    }
    return track * ratio + lineBox(card && card.querySelector('.t'));
  }

  function fileTileHeight(card) {
    if (!card) return 0;
    var cs = getComputedStyle(card);
    var row = parseFloat(cs.gridTemplateRows);
    var pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    return (row > 0 ? row : 0) + pad;
  }

  function libraryCardHeight(card, rem) {
    var collage = card && card.querySelector('.library-collage');
    var h = 0;
    if (collage) {
      var ch = parseFloat(getComputedStyle(collage).height);
      if (ch > 0) h += ch;
    }
    h += lineBox(card && card.querySelector('.library-card-title'));
    return h > 0 ? h : 7.5 * rem;
  }

  function placeCols(host, cols) {
    if (!host) return;
    host.style.setProperty('--cols', String(cols));
  }

  function homeLibraryBox() {
    var panel = document.querySelector('.home-panel-libraries');
    if (!panel) return { w: 0, h: 0 };
    var box = spaceOf(panel);
    if (box.w > 0 && box.h > 0) return box;
    var panels = document.querySelector('.home-panels');
    if (!panels) return { w: 0, h: 0 };
    box = spaceOf(panels);
    var pcs = getComputedStyle(panel);
    box.w = Math.max(0, box.w - (parseFloat(pcs.paddingLeft) || 0) - (parseFloat(pcs.paddingRight) || 0));
    box.h = Math.max(0, box.h - (parseFloat(pcs.paddingTop) || 0) - (parseFloat(pcs.paddingBottom) || 0));
    return box;
  }

  function floatAdjustedBox(box) {
    var w = box.w;
    var h = box.h;
    var page = document.querySelector('.home-page');
    if (page && page.classList.contains('is-inset-float')) {
      var span = parseFloat(page.dataset.insetSpan);
      if (span > 0) h = Math.max(0, h - span);
    }
    return { w: w, h: h };
  }

  function homeTileW(box) {
    var b = floatAdjustedBox(box);
    if (!(b.w > 0) || !(b.h > 0)) return 0;
    return Math.min(b.w, Math.max(b.w, b.h) / 5);
  }

  function sizeHomeTabs(tileW) {
    var tabs = document.querySelector('.home-tabs');
    if (!tabs || !(tileW > 0)) return;
    var parent = tabs.parentElement;
    var avail = parent ? contentWidth(parent) : tileW;
    tabs.classList.remove('is-sized');
    tabs.style.setProperty('--home-tab-scale', '1');
    tabs.style.width = 'max-content';
    var natural = tabs.offsetWidth;
    if (!(natural > 0)) {
      tabs.style.width = '';
      return;
    }
    var want = tileW;
    if (window.matchMedia('(orientation: portrait)').matches) want = tileW * 2;
    var used = Math.min(avail > 0 ? avail : want, want);
    tabs.style.width = used.toFixed(2) + 'px';
    tabs.style.setProperty('--home-tab-scale', (used / natural).toFixed(4));
    tabs.classList.add('is-sized');
  }

  var squareColsAgain = false;

  function retrySquareCols() {
    if (squareColsAgain) return;
    squareColsAgain = true;
    requestAnimationFrame(function () {
      squareColsAgain = false;
      squareCols(false);
    });
  }

  function squareCols(again) {
    if (again === undefined) again = true;
    var r = remPx();
    var items = document.getElementById('items');
    if (items) {
      var host = items.closest('.library-main-card') || items;
      var cards = items.querySelectorAll(':scope > a.card');
      if (cards.length) {
        var box = librarySpace(items);
        if (!(box.w > 0)) {
          if (again) retrySquareCols();
        } else {
          var ph = posterTileHeight(172, cards[0]);
          placeCols(host, chooseCols(cards.length, box.w, box.h, 172, 172, ph, gapPx(items, r)));
        }
      }
      var list = items.querySelector(':scope > .file-list');
      if (list) {
        var files = list.querySelectorAll(':scope > a.file-card');
        var fbox = librarySpace(items);
        if (!(fbox.w > 0)) {
          if (again) retrySquareCols();
        } else {
          var fh = fileTileHeight(files[0]);
          placeCols(host, chooseCols(files.length, fbox.w, fbox.h, 18 * r, 22 * r, fh, gapPx(list, 0.75 * r)));
        }
      }
    }
    var libs = document.querySelector('.home-panel-libraries .library-grid');
    if (libs) {
      var lc = libs.querySelectorAll(':scope > .library-card');
      var lb = spaceOf(libs.parentElement);
      if (!(lb.w > 0) || !(lb.h > 0)) {
        if (again) retrySquareCols();
        var hiddenBox = homeLibraryBox();
        var hiddenTile = homeTileW(hiddenBox);
        if (hiddenTile > 0) {
          sizeHomeTabs(hiddenTile);
        }
      } else {
        lb = floatAdjustedBox(lb);
        var tileW = (lb.w > 0 && lb.h > 0) ? Math.min(lb.w, Math.max(lb.w, lb.h) / 5) : 0;
        var lh = titleCardHeight(tileW) + 0.85 * r;
        placeCols(libs, chooseCols(lc.length, lb.w, lb.h, tileW, tileW, lh, gapPx(libs, r)));
        libs.style.setProperty('--library-card-w', tileW.toFixed(2) + 'px');
        libs.style.setProperty('--library-card-h', lh.toFixed(2) + 'px');
        sizeHomeTabs(tileW);
      }
    }
    var cont = document.getElementById('continue');
    if (cont) {
      var contPanel = cont.closest('.home-panel-continue');
      var cc = cont.querySelectorAll(':scope > a.card');
      if (contPanel && !contPanel.hidden && cc.length) {
        var cb = spaceOf(contPanel);
        if (cb.w > 0) {
          var ch = posterTileHeight(172, cc[0]);
          placeCols(contPanel, chooseCols(cc.length, cb.w, cb.h, 172, 172, ch, gapPx(cont, r)));
        }
      }
    }
    var recent = document.getElementById('recent');
    if (recent) {
      var recentPanel = recent.closest('.home-panel-latest');
      var rc = recent.querySelectorAll(':scope > a.card');
      if (recentPanel && !recentPanel.hidden && rc.length) {
        var rw = contentWidth(recentPanel);
        if (rw > 0) {
          var rhgt = spaceOf(recentPanel).h;
          var rh = posterTileHeight(172, rc[0]);
          placeCols(recentPanel, chooseCols(rc.length, rw, rhgt, 172, 172, rh, gapPx(recent, r)));
        }
      }
    }
    document.dispatchEvent(new CustomEvent('servemedia:layout'));
  }

  document.addEventListener('DOMContentLoaded', squareCols);
  document.addEventListener('htmx:afterSwap', squareCols);
  document.addEventListener('servemedia:tabs', squareCols);
  window.addEventListener('resize', squareCols);

  function pollSource(e) {
    var xhr = e.detail && e.detail.xhr;
    return xhr && requestSource.get(xhr);
  }

  // Skip background polls while a dialog is open. Allow a swap whose target is
  // inside a dialog, or whose request came from the open dialog.
  document.addEventListener('htmx:beforeSwap', function (e) {
    var target = e.detail && e.detail.target;
    if (!target || !target.contains) return;
    var dlg = openDialog();
    if (dlg && !dlg.contains(target) && !target.closest('dialog')) {
      var src = pollSource(e);
      if (!(src && dlg.contains(src))) {
        e.detail.shouldSwap = false;
        return;
      }
    }
    var active = document.activeElement;
    if (active && target.contains(active)) {
      if ((active.closest && active.closest('.editable.is-editing')) || isField(active)) {
        e.detail.shouldSwap = false;
        return;
      }
    }
    if (selectionIn(target)) {
      e.detail.shouldSwap = false;
      return;
    }
    var src = pollSource(e);
    if (target.id === 'items-live' && src && src.id === 'items-live') {
      if (patchItemsLive(target, responseHTML(e.detail))) {
        e.detail.shouldSwap = false;
        return;
      }
    }
    restoreFocus = null;
    if (active && target.contains(active)) {
      restoreFocus = focusKey(active);
    }
  });

  document.addEventListener('htmx:afterSwap', function (e) {
    if (!restoreFocus) return;
    var root = (e.detail && e.detail.target) || document;
    var el = null;
    try {
      el = root.querySelector(restoreFocus);
    } catch (err) {}
    if (!el && restoreFocus.charAt(0) === '#') {
      el = document.getElementById(restoreFocus.slice(1));
    }
    restoreFocus = null;
    if (el && typeof el.focus === 'function') el.focus();
  });
})();

(function () {
  var cm = null;
  var loading = null;

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[src="' + src + '"]');
      if (existing) {
        if (existing.getAttribute('data-loaded') === '1' || (src.indexOf('codemirror.min.js') !== -1 && typeof CodeMirror !== 'undefined')) {
          resolve();
          return;
        }
        existing.addEventListener('load', function () { resolve(); });
        existing.addEventListener('error', function () { reject(new Error(src)); });
        return;
      }
      var s = document.createElement('script');
      s.src = src;
      s.onload = function () { s.setAttribute('data-loaded', '1'); resolve(); };
      s.onerror = function () { reject(new Error(src)); };
      document.head.appendChild(s);
    });
  }

  function loadCSS(href) {
    if (document.querySelector('link[href="' + href + '"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }

  function editorFor(ta) {
    var sib = ta.previousElementSibling;
    if (sib && sib.CodeMirror) return sib.CodeMirror;
    sib = ta.nextElementSibling;
    if (sib && sib.CodeMirror) return sib.CodeMirror;
    return null;
  }

  function initCM() {
    var ta = document.getElementById('overlay-yaml');
    if (!ta || typeof CodeMirror === 'undefined') return;
    var existing = editorFor(ta);
    if (existing) {
      cm = existing;
      ta.setAttribute('data-cm-ready', '1');
      cm.refresh();
      return;
    }
    if (ta.getAttribute('data-cm-ready') === '1' && cm && cm.getTextArea && cm.getTextArea() === ta) {
      cm.refresh();
      return;
    }
    cm = CodeMirror.fromTextArea(ta, { mode: 'yaml', lineNumbers: true, lineWrapping: true, theme: 'servemedia' });
    ta.setAttribute('data-cm-ready', '1');
    cm.refresh();
  }

  function saveCM() {
    if (cm && cm.save) cm.save();
  }

  function ensureCM() {
    if (!document.getElementById('overlay-yaml')) return;
    loadCSS('/static/vendor/codemirror/codemirror.min.css');
    if (typeof CodeMirror !== 'undefined') {
      initCM();
      return;
    }
    if (!loading) {
      loading = loadScript('/static/vendor/codemirror/codemirror.min.js').then(function () {
        return loadScript('/static/vendor/codemirror/yaml.min.js');
      });
    }
    loading.then(initCM).catch(function () {});
  }

  document.addEventListener('htmx:afterSwap', ensureCM);
  document.addEventListener('htmx:configRequest', function (e) {
    var elt = e.detail && e.detail.elt;
    if (!elt || !elt.closest) return;
    if (elt.id === 'engines-matchmedia-form' || elt.closest('#engines-matchmedia-form') || elt.id === 'engines-save' || elt.id === 'engines-restore') {
      saveCM();
    }
  });
  document.addEventListener('submit', function (e) {
    if (e.target && e.target.id === 'engines-matchmedia-form') saveCM();
  }, true);

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#webhook-copy-key')) {
      var key = document.getElementById('webhook-api-key');
      if (key && navigator.clipboard) navigator.clipboard.writeText(key.value || '').catch(function () {});
      return;
    }
    if (t.closest('#test-webhooks')) {
      var testResult = document.getElementById('webhook-test-result');
      if (!testResult) return;
      testResult.textContent = 'Sending test…';
      fetch('/hx/integrations/webhooks/test', { method: 'POST', credentials: 'same-origin' })
        .then(function (r) { return r.text(); })
        .then(function (text) { testResult.textContent = text; })
        .catch(function (err) { testResult.textContent = String(err); });
      return;
    }
    if (!t.closest('#add-destination')) return;
    var destWrap = document.getElementById('webhook-destinations');
    var destCount = document.getElementById('dest-count');
    if (!destWrap || !destCount) return;
    var n = parseInt(destCount.value || '0', 10);
    var first = destWrap.querySelector('.webhook-destination');
    if (!first) return;
    var clone = first.cloneNode(true);
    clone.setAttribute('data-index', String(n));
    var legend = clone.querySelector('legend');
    if (legend) legend.textContent = 'Destination ' + (n + 1);
    clone.querySelectorAll('[name]').forEach(function (el) {
      el.name = el.name.replace(/^dest_\d+_/, 'dest_' + n + '_');
      if (el.type === 'checkbox') el.checked = false;
      else if (el.tagName === 'TEXTAREA') el.value = '';
      else if (el.type !== 'hidden') el.value = '';
    });
    var hc = clone.querySelector('[name="dest_' + n + '_header_count"]');
    if (hc) hc.value = '1';
    destWrap.appendChild(clone);
    destCount.value = String(n + 1);
  });

  function heightNumber(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!/^[1-9]\d*$/.test(text)) return 0;
    var n = parseInt(text, 10);
    if (!isFinite(n) || n <= 0) return 0;
    return n;
  }

  function addHeightChip() {
    var input = document.getElementById('height-custom');
    var wrap = document.getElementById('height-chips');
    if (!input || !wrap) return;
    var n = heightNumber(input.value);
    if (!n) return;
    var existing = wrap.querySelectorAll('input[name="heights"]');
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].value === String(n)) {
        existing[i].checked = true;
        input.value = '';
        return;
      }
    }
    var label = document.createElement('label');
    label.className = 'chip chip-custom';
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.name = 'heights';
    box.value = String(n);
    box.checked = true;
    var span = document.createElement('span');
    span.textContent = n + 'p';
    var remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-remove';
    remove.setAttribute('aria-label', 'Remove ' + n + 'p');
    remove.textContent = '\u00d7';
    label.appendChild(box);
    label.appendChild(span);
    label.appendChild(remove);
    wrap.appendChild(label);
    input.value = '';
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#height-add')) {
      e.preventDefault();
      addHeightChip();
      return;
    }
    var remove = t.closest('.chip-remove');
    if (!remove) return;
    e.preventDefault();
    var chip = remove.closest('.chip');
    if (chip) chip.remove();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var t = e.target;
    if (!t || t.id !== 'height-custom') return;
    e.preventDefault();
    addHeightChip();
  });

  var contextField = null;
  var contextImage = null;
  var swallowLinkClick = false;
  var textInputTypes = { text: 1, search: 1, email: 1, url: 1, tel: 1, password: 1, number: 1 };

  function textFieldTarget(el) {
    if (!el || !el.closest) return null;
    if (el.closest('.CodeMirror')) return null;
    var area = el.closest('textarea');
    if (area) return area;
    var input = el.closest('input');
    if (input) {
      var type = (input.getAttribute('type') || 'text').toLowerCase();
      return textInputTypes[type] ? input : null;
    }
    var rich = el.closest('[contenteditable]');
    if (!rich || rich.getAttribute('contenteditable') === 'false') return null;
    return rich;
  }

  function fieldText(field) {
    if (!field) return '';
    if (field.isContentEditable) return field.textContent || '';
    return field.value || '';
  }

  function fieldSelectedText(field) {
    if (!field) return '';
    if (field.isContentEditable) {
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount || !field.contains(sel.anchorNode)) return '';
      return sel.toString();
    }
    if (field.selectionStart == null || field.selectionEnd == null || field.selectionStart === field.selectionEnd) return '';
    return String(field.value || '').slice(field.selectionStart, field.selectionEnd);
  }

  function fieldLocked(field) {
    return !!(field && (field.readOnly || field.disabled));
  }

  function commandAvailable(name) {
    try {
      return document.queryCommandEnabled(name);
    } catch (err) {
      return false;
    }
  }

  function commandEnabled(id, field) {
    if (!field || field.disabled) return false;
    var locked = fieldLocked(field);
    if (id === 'selectall') return fieldText(field).length > 0;
    if (id === 'copy') return fieldSelectedText(field).length > 0;
    if (id === 'cut') return fieldSelectedText(field).length > 0 && !locked;
    if (id === 'paste') return !locked;
    if (id === 'undo') return !locked && commandAvailable('undo');
    if (id === 'redo') return !locked && commandAvailable('redo');
    return false;
  }

  function contextMenu() {
    var menu = document.getElementById('app-context-menu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'app-context-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    var empty = document.createElement('p');
    empty.className = 'app-context-menu-empty';
    empty.textContent = '¯\_(ツ)_/¯';
    menu.appendChild(empty);
    var list = document.createElement('div');
    list.className = 'app-context-menu-items';
    list.hidden = true;
    var cmds = [
      ['selectall', 'Select all'],
      ['copy', 'Copy'],
      ['cut', 'Cut'],
      ['paste', 'Paste'],
      ['undo', 'Undo'],
      ['redo', 'Redo']
    ];
    for (var i = 0; i < cmds.length; i++) {
      var item = document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-cmd', cmds[i][0]);
      item.textContent = cmds[i][1];
      list.appendChild(item);
    }
    var peekItem = document.createElement('div');
    peekItem.setAttribute('role', 'menuitem');
    peekItem.setAttribute('data-cmd', 'peek');
    peekItem.textContent = 'Peek';
    peekItem.hidden = true;
    list.appendChild(peekItem);
    menu.appendChild(list);
    menu.addEventListener('dragstart', function (e) {
      e.preventDefault();
    });
    document.body.appendChild(menu);
    return menu;
  }

  function menuHost() {
    var dialogs = document.querySelectorAll('dialog[open]');
    return dialogs.length ? dialogs[dialogs.length - 1] : document.body;
  }

  function menuItemFromEvent(e) {
    var t = e.target;
    if (!t || !t.closest) return null;
    return t.closest('#app-context-menu [data-cmd]');
  }

  function hideContextMenu() {
    var menu = document.getElementById('app-context-menu');
    if (menu) menu.hidden = true;
    contextField = null;
    contextImage = null;
  }

  function placeContextMenu(menu, x, y) {
    var host = menuHost();
    if (menu.parentNode !== host) host.appendChild(menu);
    menu.hidden = false;
    var left = x;
    var top = y;
    if (host === document.body) {
      menu.style.position = 'fixed';
    } else {
      var box = host.getBoundingClientRect();
      var style = window.getComputedStyle(host);
      var borderL = parseFloat(style.borderLeftWidth) || 0;
      var borderT = parseFloat(style.borderTopWidth) || 0;
      menu.style.position = 'absolute';
      left = x - box.left - borderL + host.scrollLeft;
      top = y - box.top - borderT + host.scrollTop;
    }
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    var rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth) {
      menu.style.left = (left - (rect.right - window.innerWidth) - 4) + 'px';
    }
    if (rect.bottom > window.innerHeight) {
      menu.style.top = (top - (rect.bottom - window.innerHeight) - 4) + 'px';
    }
  }

  function showContextMenu(x, y, field, image) {
    var menu = contextMenu();
    contextField = field || null;
    contextImage = image || null;
    var empty = menu.querySelector('.app-context-menu-empty');
    var list = menu.querySelector('.app-context-menu-items');
    var items = list ? list.querySelectorAll('[data-cmd]') : [];
    if (image) {
      menu.classList.add('has-items');
      if (empty) empty.hidden = true;
      if (list) list.hidden = false;
      for (var i = 0; i < items.length; i++) {
        var peekCmd = items[i].getAttribute('data-cmd') === 'peek';
        items[i].hidden = !peekCmd;
        if (peekCmd) items[i].removeAttribute('aria-disabled');
      }
    } else if (field) {
      menu.classList.add('has-items');
      if (empty) empty.hidden = true;
      if (list) list.hidden = false;
      for (var j = 0; j < items.length; j++) {
        var id = items[j].getAttribute('data-cmd');
        if (id === 'peek') {
          items[j].hidden = true;
          continue;
        }
        items[j].hidden = false;
        if (commandEnabled(id, field)) items[j].removeAttribute('aria-disabled');
        else items[j].setAttribute('aria-disabled', 'true');
      }
    } else {
      menu.classList.remove('has-items');
      if (empty) empty.hidden = false;
      if (list) list.hidden = true;
    }
    placeContextMenu(menu, x, y);
  }

  function selectFieldAll(field) {
    field.focus();
    if (field.isContentEditable) {
      document.execCommand('selectAll');
      return;
    }
    var len = String(field.value || '').length;
    try {
      field.setSelectionRange(0, len);
    } catch (err) {}
  }

  function deleteFieldSelection(field) {
    field.focus();
    if (document.execCommand('delete')) return;
    if (typeof field.setRangeText === 'function' && field.selectionStart != null) {
      field.setRangeText('', field.selectionStart, field.selectionEnd, 'end');
    }
  }

  function insertFieldText(field, text) {
    field.focus();
    if (document.execCommand('insertText', false, text)) return;
    if (typeof field.setRangeText === 'function') {
      var start = field.selectionStart == null ? String(field.value || '').length : field.selectionStart;
      var end = field.selectionEnd == null ? start : field.selectionEnd;
      field.setRangeText(text, start, end, 'end');
    }
  }

  function runFieldCommand(id, field) {
    if (!field) return;
    field.focus();
    if (id === 'selectall') {
      selectFieldAll(field);
      return;
    }
    if (id === 'copy' || id === 'cut') {
      var selected = fieldSelectedText(field);
      if (!selected || !navigator.clipboard) return;
      navigator.clipboard.writeText(selected).then(function () {
        if (id === 'cut') deleteFieldSelection(field);
      }).catch(function () {});
      return;
    }
    if (id === 'paste') {
      if (!navigator.clipboard || !navigator.clipboard.readText) return;
      navigator.clipboard.readText().then(function (text) {
        insertFieldText(field, text);
      }).catch(function () {});
      return;
    }
    if (id === 'undo') document.execCommand('undo');
    if (id === 'redo') document.execCommand('redo');
  }

  document.addEventListener('contextmenu', function (e) {
    if (e.target && e.target.closest && e.target.closest('select, .CodeMirror')) {
      hideContextMenu();
      return;
    }
    var peekImg = e.target && e.target.closest && e.target.closest('img.poster, .library-collage img');
    if (peekImg && !peekImg.closest('dialog')) {
      e.preventDefault();
      if (peekImg.closest('a[href]')) {
        swallowLinkClick = true;
        showContextMenu(e.clientX, e.clientY, null, peekImg);
        return;
      }
      hideContextMenu();
      return;
    }
    e.preventDefault();
    var field = textFieldTarget(e.target);
    if (field && document.activeElement !== field) field.focus();
    showContextMenu(e.clientX, e.clientY, field);
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hideContextMenu();
  });
  document.addEventListener('pointerdown', function (e) {
    var menu = document.getElementById('app-context-menu');
    if (!menu || menu.hidden) return;
    if (e.target && menu.contains(e.target)) {
      e.preventDefault();
      return;
    }
    hideContextMenu();
  });
  document.addEventListener('pointerup', function (e) {
    var menu = document.getElementById('app-context-menu');
    if (!menu || menu.hidden) return;
    var item = menuItemFromEvent(e);
    if (!item || item.getAttribute('aria-disabled') === 'true') return;
    var id = item.getAttribute('data-cmd');
    if (id === 'peek' && contextImage) {
      var img = contextImage;
      hideContextMenu();
      if (window.servemediaShowPeek) window.servemediaShowPeek(img);
      return;
    }
    if (!contextField) return;
    var field = contextField;
    hideContextMenu();
    runFieldCommand(id, field);
  });
  document.addEventListener('click', function (e) {
    if (!swallowLinkClick) return;
    swallowLinkClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  window.addEventListener('resize', hideContextMenu);
  window.addEventListener('scroll', hideContextMenu, true);

  var bigPictureTimer = 0;
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('#big-picture') : null;
    if (!btn) return;
    e.preventDefault();
    if (btn.getAttribute('data-webkit') !== '1') {
      showBigPictureNotice();
      return;
    }
    var on = btn.getAttribute('aria-pressed') === 'true';
    btn.setAttribute('aria-pressed', on ? 'false' : 'true');
    window.location = 'servemedia://window/big-picture';
  });

  function showBigPictureNotice() {
    var note = document.getElementById('big-picture-notice');
    if (!note) {
      note = document.createElement('p');
      note.id = 'big-picture-notice';
      note.className = 'big-picture-notice';
      note.setAttribute('role', 'alert');
      document.body.appendChild(note);
    }
    note.textContent = 'big picture is not supported in a browser';
    note.hidden = false;
    if (bigPictureTimer) clearTimeout(bigPictureTimer);
    bigPictureTimer = setTimeout(function () {
      note.hidden = true;
    }, 4000);
  }

  document.body.addEventListener('htmx:responseError', function (e) {
    var detail = e.detail;
    if (!detail || !detail.xhr) return;
    var elt = detail.elt;
    var target = detail.target;
    var aimed = target && target.id === 'settings-panel';
    if (!aimed && elt && elt.getAttribute && elt.getAttribute('hx-target') === '#settings-panel') aimed = true;
    if (!aimed && elt && elt.closest && elt.closest('#settings-panel')) aimed = true;
    if (!aimed) return;
    var panel = document.getElementById('settings-panel');
    if (!panel) return;
    var level = detail.xhr.status >= 500 ? 'error' : 'warn';
    var text = String(detail.xhr.responseText || '').replace(/^\s+|\s+$/g, '');
    if (!text) text = level === 'error' ? 'Save failed' : 'Could not save';
    var note = panel.querySelector('.settings-notice');
    if (!note) {
      note = document.createElement('p');
      note.setAttribute('role', 'status');
      panel.insertBefore(note, panel.firstChild);
    }
    note.className = 'settings-notice settings-notice-' + level;
    note.textContent = text;
  });

  bindTopbarTrail();
})();

function bindTopbarTrail() {
  var heading = document.querySelector('.topbar-title');
  if (!heading) return;
  var track = heading.querySelector('.topbar-title-track');
  if (!track) return;

  var SPEED = 30;
  var full = heading.getAttribute('aria-label') || track.textContent || '';
  var anim = null;
  var mode = 'idle';
  var hovering = false;
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var coarse = window.matchMedia('(pointer: coarse)').matches;

  function bigPicture() {
    var btn = document.getElementById('big-picture');
    return !!(btn && btn.getAttribute('aria-pressed') === 'true');
  }

  function available() {
    var cs = window.getComputedStyle(heading);
    var pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    return Math.max(0, heading.clientWidth - pad);
  }

  function clearMotion() {
    if (anim) {
      anim.cancel();
      anim = null;
    }
    track.classList.remove('is-marquee');
    track.style.animationDuration = '';
    track.style.transform = '';
  }

  function setText(text) {
    track.textContent = text;
    track.style.transform = '';
  }

  function textWidth(sample) {
    track.textContent = sample;
    track.style.transform = '';
    return track.scrollWidth;
  }

  function overflows() {
    if (!full || available() < 8) return false;
    return textWidth(full) > available() + 1;
  }

  function middleEllipsis(text) {
    var ell = '\u2026';
    var lo = 0;
    var hi = text.length - 1;
    var best = ell;
    while (lo <= hi) {
      var keep = (lo + hi) >> 1;
      var head = Math.ceil(keep / 2);
      var tail = keep - head;
      var sample = text.slice(0, head) + ell + (tail > 0 ? text.slice(text.length - tail) : '');
      if (textWidth(sample) <= available() + 1) {
        best = sample;
        lo = keep + 1;
      } else {
        hi = keep - 1;
      }
    }
    return best;
  }

  function showIdle() {
    clearMotion();
    mode = 'idle';
    if (!overflows()) {
      setText(full);
      return;
    }
    setText(middleEllipsis(full));
  }

  function startLoop() {
    if (reduced || bigPicture()) return;
    if (mode === 'loop') return;
    clearMotion();
    if (!overflows()) {
      mode = 'idle';
      setText(full);
      return;
    }
    mode = 'loop';
    track.textContent = '';
    var copy = document.createElement('span');
    copy.className = 'topbar-title-copy';
    copy.textContent = full;
    var copy2 = copy.cloneNode(true);
    copy2.setAttribute('aria-hidden', 'true');
    track.appendChild(copy);
    track.appendChild(copy2);
    track.style.animationDuration = '3s';
    track.classList.add('is-marquee');
    var distance = copy.getBoundingClientRect().width;
    if (!(distance > 1)) {
      showIdle();
      return;
    }
    track.style.animationDuration = Math.max(3, distance / 18) + 's';
  }

  function startTicker() {
    clearMotion();
    if (reduced || !overflows()) {
      showIdle();
      return;
    }
    mode = 'ticker';
    track.textContent = '';
    track.style.transform = '';
    var copy = document.createElement('span');
    copy.className = 'topbar-title-copy';
    copy.textContent = full;
    var gap = document.createElement('span');
    gap.className = 'topbar-title-gap';
    gap.setAttribute('aria-hidden', 'true');
    var copy2 = copy.cloneNode(true);
    copy2.setAttribute('aria-hidden', 'true');
    var gap2 = gap.cloneNode(true);
    track.appendChild(copy);
    track.appendChild(gap);
    track.appendChild(copy2);
    track.appendChild(gap2);
    var distance = copy.getBoundingClientRect().width + gap.getBoundingClientRect().width;
    if (!(distance > 1)) {
      showIdle();
      return;
    }
    var duration = Math.max(300, (distance / SPEED) * 1000);
    anim = track.animate(
      [
        { transform: 'translateX(0)' },
        { transform: 'translateX(' + -distance + 'px)' }
      ],
      { duration: duration, easing: 'linear', iterations: Infinity }
    );
  }

  function applyMode() {
    if (!reduced && bigPicture()) startTicker();
    else if (!reduced && hovering && !coarse) startLoop();
    else showIdle();
  }

  heading.addEventListener('pointerenter', function () {
    hovering = true;
    if (coarse || bigPicture() || reduced) return;
    startLoop();
  });
  heading.addEventListener('pointerleave', function () {
    hovering = false;
    if (coarse || bigPicture() || reduced) return;
    if (mode === 'loop') showIdle();
  });
  heading.addEventListener('click', function () {
    if (!coarse || bigPicture() || reduced) return;
    if (mode === 'loop') showIdle();
    else startLoop();
  });
  document.addEventListener('pointerdown', function (e) {
    if (!coarse || mode !== 'loop') return;
    if (heading.contains(e.target)) return;
    showIdle();
  });

  var btn = document.getElementById('big-picture');
  if (btn && window.MutationObserver) {
    new MutationObserver(function () {
      applyMode();
    }).observe(btn, { attributes: true, attributeFilter: ['aria-pressed'] });
  }

  var lastWidth = heading.clientWidth;
  function onResize() {
    if (heading.clientWidth === lastWidth) return;
    lastWidth = heading.clientWidth;
    if (!reduced && bigPicture()) startTicker();
    else if (mode === 'loop') {
      clearMotion();
      mode = 'idle';
      startLoop();
    } else showIdle();
  }
  if (window.ResizeObserver) {
    new ResizeObserver(onResize).observe(heading);
  } else {
    window.addEventListener('resize', onResize);
  }

  window.servemediaSetTopbarTrail = function (text) {
    text = text || '';
    if (text === full) return;
    full = text;
    heading.setAttribute('aria-label', full);
    applyMode();
  };

  applyMode();
}

(function () {
  var DELAY = 500;
  var SLOP = 10;
  var timer = 0;
  var source = null;
  var pointerId = null;
  var originX = 0;
  var originY = 0;
  var opening = false;
  var placing = false;
  var swallowNextClick = false;
  var peek = null;
  var dialog = null;

  function peekable(node) {
    if (!node || !node.closest) return null;
    var img = node.closest('img');
    if (!img || img.classList.contains('image-peek')) return null;
    if (img.closest('dialog')) return null;
    if (img.classList.contains('poster') || img.closest('.library-collage')) return img;
    return null;
  }

  function linkedImage(img) {
    return !!(img && img.closest('a[href]'));
  }

  function clearTimer() {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
  }

  function hidePeek() {
    if (!peek) return;
    peek.hidden = true;
    peek.removeAttribute('src');
    peek.style.transform = '';
  }

  function clearHover() {
    clearTimer();
    pointerId = null;
    source = null;
    hidePeek();
  }

  function ensurePeek() {
    if (peek) return peek;
    peek = document.createElement('img');
    peek.className = 'image-peek';
    peek.alt = '';
    peek.hidden = true;
    peek.draggable = false;
    document.body.appendChild(peek);
    return peek;
  }

  function placePeek(img) {
    placing = true;
    var node = ensurePeek();
    var box = img.getBoundingClientRect();
    node.src = img.currentSrc || img.src;
    node.style.left = box.left + 'px';
    node.style.top = box.top + 'px';
    node.style.width = box.width + 'px';
    node.style.height = box.height + 'px';
    node.style.borderRadius = getComputedStyle(img).borderRadius;
    node.hidden = false;
    placing = false;
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'image-lightbox';
    dialog.setAttribute('aria-label', 'Enlarged image');
    var view = document.createElement('img');
    view.alt = '';
    dialog.appendChild(view);
    document.body.appendChild(dialog);
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', function () {
      hidePeek();
      source = null;
      swallowNextClick = false;
    });
    return dialog;
  }

  function openLarge() {
    if (!source) return;
    var img = source;
    var rect = img.getBoundingClientRect();
    var w = rect.width * 2;
    var h = rect.height * 2;
    if (!(w > 0) || !(h > 0)) return;
    var fit = Math.min(1, window.innerWidth / w, window.innerHeight / h);
    w = Math.round(w * fit);
    h = Math.round(h * fit);
    var box = ensureDialog();
    var view = box.querySelector('img');
    view.src = img.currentSrc || img.src;
    view.style.width = w + 'px';
    view.style.height = h + 'px';
    opening = true;
    hidePeek();
    opening = false;
    if (!box.open) box.showModal();
  }

  function armMouse(img) {
    clearTimer();
    if (source !== img) hidePeek();
    source = img;
    pointerId = null;
    timer = setTimeout(function () {
      timer = 0;
      if (source !== img || !img.isConnected) {
        clearHover();
        return;
      }
      placePeek(img);
    }, DELAY);
  }

  document.addEventListener('pointerover', function (e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (dialog && dialog.open) return;
    var img = peekable(e.target);
    if (!img || linkedImage(img)) return;
    if (source === img && (timer || (peek && !peek.hidden))) return;
    armMouse(img);
  }, true);

  document.addEventListener('pointerout', function (e) {
    if (opening) return;
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (!source || (dialog && dialog.open)) return;
    if (e.target !== source && e.target !== peek) return;
    var next = e.relatedTarget;
    if (next && (next === source || next === peek)) return;
    clearHover();
  }, true);

  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    if (e.button != null && e.button !== 0) return;
    if (dialog && dialog.open) return;
    var img = peekable(e.target);
    if (!img || linkedImage(img)) return;
    clearTimer();
    hidePeek();
    source = img;
    pointerId = e.pointerId;
    originX = e.clientX;
    originY = e.clientY;
    swallowNextClick = false;
    timer = setTimeout(function () {
      timer = 0;
      if (pointerId == null || source !== img || !img.isConnected) {
        source = null;
        pointerId = null;
        return;
      }
      swallowNextClick = true;
      openLarge();
    }, DELAY);
  }, true);

  document.addEventListener('pointermove', function (e) {
    if (pointerId == null || e.pointerId !== pointerId || !timer) return;
    var dx = e.clientX - originX;
    var dy = e.clientY - originY;
    if (dx * dx + dy * dy <= SLOP * SLOP) return;
    clearTimer();
    pointerId = null;
    source = null;
  }, true);

  function endPress(e) {
    if (pointerId == null || e.pointerId !== pointerId) return;
    var waiting = timer;
    clearTimer();
    pointerId = null;
    if (waiting || !(dialog && dialog.open)) source = null;
  }

  document.addEventListener('pointerup', endPress, true);
  document.addEventListener('pointercancel', endPress, true);

  document.addEventListener('click', function (e) {
    if (swallowNextClick) {
      swallowNextClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.button !== 0 || (dialog && dialog.open)) return;
    var onPeek = peek && e.target === peek;
    var onSource = peek && !peek.hidden && peekable(e.target) === source;
    if (!onPeek && !onSource) return;
    e.preventDefault();
    e.stopPropagation();
    openLarge();
  }, true);

  document.addEventListener('scroll', function () {
    if (placing || !source || (dialog && dialog.open)) return;
    clearHover();
  }, true);

  window.servemediaShowPeek = function (img) {
    if (!img || !img.isConnected || !peekable(img)) return;
    clearTimer();
    pointerId = null;
    source = img;
    placePeek(img);
  };

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function middleEllipsis(text, fits) {
    var bestKeep = 0;
    var lo = 1;
    var hi = text.length - 1;
    while (lo <= hi) {
      var keep = (lo + hi) >> 1;
      var head = Math.ceil(keep / 2);
      var tail = keep - head;
      var candidate = text.slice(0, head) + '…' + text.slice(text.length - tail);
      if (fits(candidate)) {
        bestKeep = keep;
        lo = keep + 1;
      } else {
        hi = keep - 1;
      }
    }
    if (bestKeep < 2) return '…';
    var headKeep = Math.ceil(bestKeep / 2);
    var tailKeep = bestKeep - headKeep;
    var snapped = snapWords(text, headKeep, tailKeep);
    if (snapped) {
      var pretty = snapped[0] + ' …' + snapped[1];
      if (fits(pretty)) return pretty;
      var tight = snapped[0] + '…' + snapped[1];
      if (fits(tight)) return tight;
    }
    return text.slice(0, headKeep) + '…' + text.slice(text.length - tailKeep);
  }

  function snapWords(text, head, tail) {
    var headSlice = text.slice(0, head);
    var headSpace = headSlice.lastIndexOf(' ');
    var headEnd = headSpace > 0 ? headSpace : head;
    var tailFrom = text.length - tail;
    var tailSlice = text.slice(tailFrom);
    var tailSpace = tailSlice.indexOf(' ');
    if (tailSpace > 0) tailFrom += tailSpace + 1;
    if (headEnd < 1 || tailFrom >= text.length || headEnd >= tailFrom) return null;
    return [text.slice(0, headEnd).trimEnd(), text.slice(tailFrom).trimStart()];
  }

  function bindSpecular(card) {
    if (card.dataset.titleBound) return;
    var rest = card.querySelector('.title-rest');
    var track = card.querySelector('.title-track');
    var copy = card.querySelector('.title-copy');
    if (!rest || !track || !copy) return;
    card.dataset.titleBound = '1';
    var probe = document.createElement('span');
    probe.className = 'title-probe';
    probe.setAttribute('aria-hidden', 'true');
    rest.parentNode.appendChild(probe);
    if (!rest.dataset.full) rest.dataset.full = rest.textContent;
    function fits(sample) {
      probe.textContent = sample;
      return probe.offsetHeight <= rest.parentNode.clientHeight + 0.5;
    }
    function layout() {
      var hovering = card.classList.contains('is-marquee');
      card.classList.remove('is-marquee');
      var full = rest.dataset.full;
      if (fits(full)) {
        rest.textContent = full;
        card.classList.remove('can-marquee');
      } else {
        rest.textContent = middleEllipsis(full, fits);
        card.classList.add('can-marquee');
      }
      if (hovering && card.classList.contains('can-marquee') && !reduceMotion.matches && card.matches(':hover')) {
        startMarquee();
      }
    }
    function startMarquee() {
      card.classList.add('is-marquee');
      var distance = copy.getBoundingClientRect().height;
      track.style.animationDuration = Math.max(3, distance / 18) + 's';
    }
    card.addEventListener('pointerenter', function () {
      if (reduceMotion.matches || !card.classList.contains('can-marquee')) return;
      startMarquee();
    });
    card.addEventListener('pointerleave', function () {
      card.classList.remove('is-marquee');
    });
    card._layoutTitle = layout;
    layout();
  }

  function refreshTitles(root) {
    (root || document).querySelectorAll('.card-specular').forEach(function (card) {
      bindSpecular(card);
      if (card._layoutTitle) card._layoutTitle();
    });
  }

  reduceMotion.addEventListener('change', function () {
    if (!reduceMotion.matches) return;
    document.querySelectorAll('.card-specular.is-marquee').forEach(function (card) {
      card.classList.remove('is-marquee');
    });
  });
  document.addEventListener('DOMContentLoaded', function () { refreshTitles(); });
  document.addEventListener('servemedia:tabs', function () { refreshTitles(); });
  document.addEventListener('htmx:afterSettle', function (e) {
    refreshTitles(e.detail && e.detail.target);
  });
  window.addEventListener('resize', function () { refreshTitles(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { refreshTitles(); });

})();

(function () {
  var lock = false;

  function axisOf(el) {
    var cs = getComputedStyle(el);
    var y = /(auto|scroll|overlay)/.test(cs.overflowY);
    var x = /(auto|scroll|overlay)/.test(cs.overflowX);
    if (x && !y) return 'x';
    if (y && !x) return 'y';
    var oy = el.scrollHeight - el.clientHeight;
    var ox = el.scrollWidth - el.clientWidth;
    return ox > oy ? 'x' : 'y';
  }

  function flowSpan(inset, host) {
    var cs = getComputedStyle(inset);
    var gap = 0;
    if (host.classList.contains('home-page')) {
      var hs = getComputedStyle(host);
      gap = parseFloat(hs.rowGap) || parseFloat(hs.gap) || 0;
    }
    return inset.offsetHeight
      + (parseFloat(cs.marginTop) || 0)
      + (parseFloat(cs.marginBottom) || 0)
      + gap;
  }

  function measureHost(host, inset, scroller) {
    if (!host || !inset || !scroller) return;
    if (scroller.clientWidth < 1 || scroller.clientHeight < 1) return;
    host.dataset.insetAxis = axisOf(scroller);
    if (!host.classList.contains('is-inset-float')) {
      var span = flowSpan(inset, host);
      if (span > 0) host.dataset.insetSpan = String(span);
    }
  }

  function sync(host, inset, scroller, placement) {
    if (lock || !host || !inset || !scroller) return;
    var axis = host.dataset.insetAxis;
    var span = parseFloat(host.dataset.insetSpan);
    if ((axis !== 'x' && axis !== 'y') || !(span > 0)) {
      measureHost(host, inset, scroller);
      axis = host.dataset.insetAxis;
      span = parseFloat(host.dataset.insetSpan);
    }
    if ((axis !== 'x' && axis !== 'y') || !(span > 0)) return;
    var floating = host.classList.contains('is-inset-float');
    var topBar = placement !== 'bottom' && axis === 'y';
    var pos = axis === 'x' ? scroller.scrollLeft : scroller.scrollTop;
    if (topBar) {
      delete host.dataset.insetDock;
      delete host.dataset.insetDockPos;
      if (!floating && pos > span) {
        lock = true;
        host.classList.add('is-inset-float');
        scroller.scrollTop = pos - span;
        lock = false;
      } else if (floating && pos <= 0) {
        lock = true;
        host.classList.remove('is-inset-float');
        lock = false;
      }
      return;
    }
    // A bottom bar covers the last row while it floats. At the end of the
    // scroll, put it back in the layout and keep it there until the user
    // scrolls away, so the shorter scroller does not immediately float it again.
    var spanB = span;
    var extent = axis === 'x' ? scroller.scrollWidth - scroller.clientWidth : scroller.scrollHeight - scroller.clientHeight;
    var max = Math.max(0, extent);
    var atEnd = pos >= max - 1;
    if (floating) {
      if (pos <= spanB || atEnd) {
        lock = true;
        host.classList.remove('is-inset-float');
        if (atEnd && pos > spanB) {
          var nextMax = Math.max(0, axis === 'x' ? scroller.scrollWidth - scroller.clientWidth : scroller.scrollHeight - scroller.clientHeight);
          if (axis === 'x') scroller.scrollLeft = nextMax;
          else scroller.scrollTop = nextMax;
          host.dataset.insetDock = 'end';
          host.dataset.insetDockPos = String(axis === 'x' ? scroller.scrollLeft : scroller.scrollTop);
        } else {
          delete host.dataset.insetDock;
          delete host.dataset.insetDockPos;
        }
        lock = false;
      }
      return;
    }
    if (host.dataset.insetDock === 'end') {
      var dockPos = parseFloat(host.dataset.insetDockPos);
      if (!(dockPos >= 0)) dockPos = pos;
      if (pos > dockPos - spanB && pos < dockPos + spanB) return;
      delete host.dataset.insetDock;
      delete host.dataset.insetDockPos;
    }
    if (pos > spanB && pos < max - 1) {
      lock = true;
      host.classList.add('is-inset-float');
      delete host.dataset.insetDock;
      delete host.dataset.insetDockPos;
      lock = false;
    }
  }

  function libraryPanel() {
    return document.querySelector('.home-panel-libraries');
  }

  function jumpLibrary(pos) {
    var panel = libraryPanel();
    var page = document.querySelector('.home-page');
    if (!panel || !page) return;
    if (pos > 0) page.classList.add('is-inset-float');
    else page.classList.remove('is-inset-float');
    lock = true;
    panel.scrollTop = pos;
    lock = false;
    syncHome(true);
  }

  function jumpButtons(panel) {
    if (!panel) return null;
    var up = panel.querySelector('.library-jump-up');
    var down = panel.querySelector('.library-jump-down');
    if (!up || !down) return null;
    return { up: up, down: down };
  }

  function placeLibraryJump(panel) {
    var btns = jumpButtons(panel);
    if (!btns) return;
    var mid = panel.clientHeight / 2;
    var upTop = Math.max(8, mid - 38) + 'px';
    var downTop = Math.max(44, mid + 4) + 'px';
    if (btns.up.style.top !== upTop) btns.up.style.top = upTop;
    if (btns.down.style.top !== downTop) btns.down.style.top = downTop;
  }

  function toggleLibraryJump(panel) {
    var btns = jumpButtons(panel);
    if (!btns) return;
    var pos = panel.scrollTop;
    var saved = parseFloat(panel.dataset.libraryReturn);
    btns.up.hidden = !(pos > 8);
    btns.down.hidden = !(isFinite(saved) && Math.abs(saved - pos) > 8);
  }

  function measureHome() {
    var page = document.querySelector('.home-page');
    if (!page) return;
    var tabs = page.querySelector('.home-tabs');
    var panel = page.querySelector('.home-panel:not([hidden])');
    if (!tabs || !panel) return;
    page.dataset.insetPlace = window.matchMedia('(orientation: portrait)').matches ? 'bottom' : 'top';
    measureHost(page, tabs, panel);
  }

  function syncHome(place) {
    var page = document.querySelector('.home-page');
    if (!page) return;
    var tabs = page.querySelector('.home-tabs');
    var panel = page.querySelector('.home-panel:not([hidden])');
    if (!tabs || !panel) return;
    var was = page.classList.contains('is-inset-float');
    sync(page, tabs, panel, page.dataset.insetPlace === 'bottom' ? 'bottom' : 'top');
    if (place || was !== page.classList.contains('is-inset-float')) placeLibraryJump(panel);
    toggleLibraryJump(panel);
  }

  function syncCard(card) {
    if (!card) return;
    sync(card, card.querySelector('.library-notch'), card.querySelector('.library-main-body'), 'top');
  }

  function syncAll() {
    measureHome();
    var cards = document.querySelectorAll('.library-main-card');
    for (var i = 0; i < cards.length; i++) {
      measureHost(cards[i], cards[i].querySelector('.library-notch'), cards[i].querySelector('.library-main-body'));
    }
    syncHome(true);
    for (var j = 0; j < cards.length; j++) syncCard(cards[j]);
  }

  var scrollFrame = 0;
  var pendingHome = false;
  var pendingCard = null;
  document.addEventListener('scroll', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.home-page')) pendingHome = true;
    var card = t.closest('.library-main-card');
    if (card && t.closest('.library-main-body')) pendingCard = card;
    if (!pendingHome && !pendingCard) return;
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(function () {
      scrollFrame = 0;
      var home = pendingHome;
      var cardNow = pendingCard;
      pendingHome = false;
      pendingCard = null;
      if (home) syncHome(false);
      if (cardNow) syncCard(cardNow);
    });
  }, { capture: true, passive: true });
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var panel = libraryPanel();
    if (!panel) return;
    if (t.closest('.library-jump-up')) {
      if (panel.scrollTop > 8) panel.dataset.libraryReturn = String(panel.scrollTop);
      jumpLibrary(0);
      return;
    }
    if (t.closest('.library-jump-down')) {
      var saved = parseFloat(panel.dataset.libraryReturn);
      if (isFinite(saved)) jumpLibrary(saved);
    }
  });
  window.addEventListener('resize', syncAll);
  document.addEventListener('servemedia:tabs', syncAll);
  document.addEventListener('servemedia:layout', syncAll);
  document.addEventListener('htmx:afterSettle', syncAll);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncAll);
  else syncAll();
})();
