/* Iceland Aero Agents – Staff Portal
   Large tools load only when they're used (December 2026), so ordinary visits
   stay light: the PDF maker (certificates, training records), the Word
   converter (briefing and manual uploads) and the Excel tool (roster upload,
   Excel downloads). Each loads once, then stays loaded for the visit. */
(function () {
  var SRC = { pdf: "vendor/jspdf-2.5.1.umd.min.js", word: "vendor/mammoth-1.9.1.browser.min.js", excel: "vendor/xlsx-0.18.5.mini.min.js" };
  var NAME = { pdf: "PDF", word: "Word", excel: "Excel" };
  var READY = {
    pdf: function () { return window.jspdf && window.jspdf.jsPDF; },
    word: function () { return window.mammoth; },
    excel: function () { return window.XLSX; }
  };
  var pending = {};
  function load(kind) {
    if (READY[kind]()) return Promise.resolve();
    if (pending[kind]) return pending[kind];
    pending[kind] = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = SRC[kind]; s.async = true;
      s.onload = function () { if (READY[kind]()) resolve(); else { delete pending[kind]; reject(new Error("The " + NAME[kind] + " tool didn’t start – reload the page and try again.")); } };
      s.onerror = function () { delete pending[kind]; s.remove(); reject(new Error("The " + NAME[kind] + " tool couldn’t load – check the connection and try again.")); };
      document.head.appendChild(s);
    });
    return pending[kind];
  }
  // Load a tool, then run fn. If loading fails, onError(message) is called (or an alert).
  function run(kind, fn, onError) {
    return load(kind).then(fn, function (e) { if (onError) onError(e.message); else window.alert(e.message); });
  }
  window.IAALoad = { load: load, run: run };
})();
