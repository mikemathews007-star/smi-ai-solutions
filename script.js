/* SMI AI Solutions — site interactions */
(function () {
  "use strict";

  /* Current year in footer */
  var yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  /* Mobile menu */
  var toggle = document.querySelector(".menu-toggle");
  var mobileNav = document.getElementById("mobile-nav");

  if (toggle && mobileNav) {
    toggle.addEventListener("click", function () {
      var open = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!open));
      mobileNav.hidden = open;
    });

    mobileNav.addEventListener("click", function (e) {
      if (e.target.tagName === "A") {
        toggle.setAttribute("aria-expanded", "false");
        mobileNav.hidden = true;
      }
    });
  }

  /* Scroll reveal */
  var targets = document.querySelectorAll(
    ".problem-card, .card, .price-band, .step, .why-panel, .faq details, .contact-form, .check-list li"
  );

  if ("IntersectionObserver" in window) {
    Array.prototype.forEach.call(targets, function (el, i) {
      el.classList.add("reveal");
      el.style.transitionDelay = (i % 4) * 70 + "ms";
    });

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );

    Array.prototype.forEach.call(targets, function (el) { io.observe(el); });
  }

  /* =================================================================
     CONTACT FORM CONFIG  —  the only part you need to touch
     =================================================================
     Using Netlify Forms (default): leave this exactly as it is.
     Netlify detects the form at deploy time; submissions appear under
     Forms in your site dashboard. Nothing to paste in.

     Switching to Formspree instead: set FORM_MODE to "formspree" and
     paste your endpoint from formspree.io into FORM_ENDPOINT.
     ================================================================= */
  var FORM_MODE = "netlify";                 // "netlify" | "formspree"
  var FORM_ENDPOINT = "https://formspree.io/f/YOUR_FORM_ID";
  /* ================================================================= */

  var form = document.getElementById("auditForm");
  var status = document.getElementById("formStatus");

  if (form) {
    var submitBtn = form.querySelector('button[type="submit"]');
    var originalLabel = submitBtn ? submitBtn.textContent : "";

    form.addEventListener("submit", function (e) {
      e.preventDefault();

      /* --- validate --- */
      var required = form.querySelectorAll("[required]");
      var firstBad = null;

      Array.prototype.forEach.call(required, function (input) {
        var bad = !input.value.trim() || (input.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.value));
        input.setAttribute("aria-invalid", bad ? "true" : "false");
        if (bad && !firstBad) firstBad = input;
      });

      if (firstBad) {
        status.textContent = "Please fill in the highlighted fields.";
        status.className = "form-status err";
        firstBad.focus();
        return;
      }

      /* --- submit --- */
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Sending…"; }
      status.textContent = "";
      status.className = "form-status";

      var data = new FormData(form);
      var url, options;

      if (FORM_MODE === "formspree") {
        url = FORM_ENDPOINT;
        options = { method: "POST", body: data, headers: { Accept: "application/json" } };
      } else {
        // Netlify expects url-encoded data posted back to the page itself
        var pairs = [];
        data.forEach(function (value, key) {
          pairs.push(encodeURIComponent(key) + "=" + encodeURIComponent(value));
        });
        url = form.getAttribute("action") || window.location.pathname;
        options = {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: pairs.join("&")
        };
      }

      fetch(url, options)
        .then(function (res) {
          if (!res.ok) throw new Error("Status " + res.status);
          form.reset();
          status.textContent =
            "Thanks — we've got it. We'll be in touch within one business day to set up your free audit.";
          status.className = "form-status ok";
        })
        .catch(function () {
          status.innerHTML =
            'Something went wrong sending that. Please call <a href="tel:+18005116915">1-800-511-6915</a> ' +
            'or email <a href="mailto:info@smisolutions.io">info@smisolutions.io</a>.';
          status.className = "form-status err";
        })
        .then(function () {
          if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = originalLabel; }
        });
    });
  }
})();
