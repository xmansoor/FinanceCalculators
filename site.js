/* FinQuant Labs shared header for all calculator pages. Add: <script src="site.js" defer></script> */
(function () {
  var cs = document.currentScript, act = cs && cs.getAttribute('data-active'), none = act === 'none' || act === 'audit';
  var h = document.createElement('header');
  h.className = 'fq-hd';
  h.innerHTML =
    '<div class="fq-top"><div class="fq-topin"><span>Built by a chartered accountant. Free to use.</span><span class="fq-tl"><a href="about.html">About</a><a href="terms.html">Terms of use</a><a href="privacy.html">Privacy</a><a href="wacc.html#fb">Feedback</a></span></div></div>' +
    '<div class="fq-bar">' +
    '<a class="fq-logo" href="index.html" aria-label="FinQuant Labs home"><svg width="34" height="34" viewBox="0 0 30 30" aria-hidden="true"><rect x="3" y="15" width="6" height="12" rx="2" fill="#3b82f6"/><rect x="12" y="9" width="6" height="18" rx="2" fill="#6b8cf6"/><rect x="21" y="3" width="6" height="24" rx="2" fill="#8b5cf6"/></svg><span><b>FinQuant Labs</b><small>Calculators that show their working</small></span></a>' +
    '<nav class="fq-nav" id="fqnav" aria-label="Main"><a href="index.html">Home</a><a '+(none?'':'class="on" aria-current="page" ')+'href="index.html#calculators">Calculators</a><a '+(act==='audit'?'class="on" aria-current="page" ':'')+'href="index.html#audit">Audit Intelligence</a><a href="index.html#assistant">AI Assistant</a><a href="index.html#pricing">Pricing</a><a href="index.html#resources">Resources</a><a class="fq-mo fq-mo1" href="about.html">About</a><a class="fq-mo" href="terms.html">Terms of use</a><a class="fq-mo" href="privacy.html">Privacy</a><a class="fq-mo" href="wacc.html#fb">Feedback</a></nav>' +
    '<a class="fq-cta" href="wacc.html">Get Started</a>' +
    '<button class="fq-menu" id="fqmenu" type="button" aria-label="Open menu" aria-expanded="false"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>' +
    '</div>';
  document.body.insertBefore(h, document.body.firstChild);
  var f = document.createElement('footer');
  f.className = 'fq-ft';
  f.innerHTML = '<div class="fq-ftin"><p>&copy; ' + new Date().getFullYear() + ' FinQuant Labs. All rights reserved. Calculators support professional judgement and are not advice. Verify inputs against their sources.</p><p class="fq-fl"><a href="about.html">About</a><a href="terms.html">Terms of use</a><a href="privacy.html">Privacy</a><a href="wacc.html#fb">Feedback</a></p></div>';
  document.body.appendChild(f);
  var here = location.pathname.split('/').pop() || 'index.html';
  [].forEach.call(h.querySelectorAll('.fq-tl a,.fq-mo'), function (a) { var t = a.getAttribute('href').split('#')[0]; if (t === here && t !== 'wacc.html') a.className += ' on'; });
  var nav = document.getElementById('fqnav'), b = document.getElementById('fqmenu');
  b.addEventListener('click', function () { var o = nav.classList.toggle('open'); b.setAttribute('aria-expanded', o ? 'true' : 'false'); });
  window.addEventListener('scroll', function () { h.classList.toggle('solid', window.scrollY > 10); }, { passive: true });
  // Vercel Web Analytics: anonymous page counts, no cookies. Skipped on pages that promise no network access.
  // Using @vercel/analytics package for official analytics integration
  if (!document.querySelector('meta[http-equiv="Content-Security-Policy"]') && !/^(localhost|127\.)/.test(location.hostname)) {
    // Initialize analytics queue
    window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
    // Load the Vercel Analytics script
    var va = document.createElement('script'); 
    va.defer = true; 
    va.src = '/_vercel/insights/script.js'; 
    document.head.appendChild(va);
  }
})();
