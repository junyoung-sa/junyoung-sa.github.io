// Header background once the hero has scrolled away, the lattice dimming below the hero, and the current section in the nav.
(function () {
  'use strict';
  if (!('IntersectionObserver' in window)) return;

  var header = document.querySelector('.site-header');
  var hero = document.querySelector('.hero');
  if (header && hero) {
    new IntersectionObserver(function (entries) {
      header.classList.toggle('is-scrolled', !entries[entries.length - 1].isIntersecting);
    }, { rootMargin: '-56px 0px 0px 0px' }).observe(hero);

    // Dim the lattice once most of the hero has scrolled away (see #lattice in the CSS).
    new IntersectionObserver(function (entries) {
      var e = entries[entries.length - 1];
      document.documentElement.classList.toggle('past-hero', e.intersectionRatio < 0.5);
    }, { threshold: [0, 0.5, 1] }).observe(hero);
  }

  var links = {};
  Array.prototype.forEach.call(document.querySelectorAll('.site-nav a[href^="#"]'), function (a) {
    links[a.getAttribute('href').slice(1)] = a;
  });
  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      var a = links[e.target.id];
      if (!a) return;
      a.classList.toggle('is-active', e.isIntersecting);
      if (e.isIntersecting) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  Object.keys(links).forEach(function (id) {
    var el = document.getElementById(id);
    if (el) observer.observe(el);
  });
})();

// Figure lightbox: a native modal <dialog> showing the 2x image. Each figure is a link to
// that image, so without JavaScript the link still opens it. Esc, a click anywhere or the
// Close button closes the dialog, Tab stays inside it, and focus returns to the figure.
(function () {
  'use strict';
  var views = document.querySelectorAll('.fig-view');
  if (!views.length || typeof HTMLDialogElement !== 'function') return;

  var corners = '<span class="fig-corner tl"></span><span class="fig-corner tr"></span>' +
    '<span class="fig-corner bl"></span><span class="fig-corner br"></span>';
  var dlg = document.createElement('dialog');
  dlg.className = 'lightbox';
  dlg.setAttribute('aria-labelledby', 'lb-label');
  dlg.setAttribute('aria-describedby', 'lb-caption');
  dlg.innerHTML =
    '<div class="lb-inner">' +
      '<div class="lb-head">' +
        '<p class="fig-label" id="lb-label"></p>' +
        '<button type="button" class="btn lb-close">Close<kbd>Esc</kbd></button>' +
      '</div>' +
      '<div class="lb-view"><span class="fig-plate"><img alt="" decoding="async"></span>' +
        '<span aria-hidden="true">' + corners + '</span></div>' +
      '<p class="lb-caption" id="lb-caption"></p>' +
    '</div>';
  document.body.appendChild(dlg);

  var img = dlg.querySelector('img');
  var label = dlg.querySelector('#lb-label');
  var caption = dlg.querySelector('#lb-caption');
  var closeBtn = dlg.querySelector('.lb-close');
  var opener = null;

  function open(view) {
    var fig = view.closest('figure');
    var thumb = view.querySelector('img');
    img.removeAttribute('src');
    img.width = +view.getAttribute('data-w');
    img.height = +view.getAttribute('data-h');
    img.alt = thumb ? thumb.alt : '';
    img.src = view.getAttribute('href');
    label.innerHTML = fig.querySelector('.fig-label').innerHTML;
    caption.textContent = fig.querySelector('figcaption').textContent;
    opener = view;
    dlg.showModal();
    closeBtn.focus();
  }

  Array.prototype.forEach.call(views, function (view) {
    view.addEventListener('click', function (e) {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      open(view);
    });
  });

  // Any click inside the open dialog (image, backdrop or button) closes it.
  dlg.addEventListener('click', function () { dlg.close(); });

  dlg.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab') return;
    var f = dlg.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])');
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  });

  dlg.addEventListener('close', function () {
    if (opener) opener.focus({ preventScroll: true });
    opener = null;
  });
})();
