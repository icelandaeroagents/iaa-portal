/* Iceland Aero Agents – Staff Portal
   Dates are shown as DD/MM/YYYY everywhere (December 2026).
   Any British-English date that has both a day and a month – "27 Nov 2026",
   "Friday 27 November", "Fri 27 Nov 07:54" – becomes 27/11/2026, keeping the
   weekday and the time where the page shows them ("Fri 27/11/2026 07:54").
   Month names on their own ("November 2026") and the dates used for
   calculations (en-CA, YYYY-MM-DD) are left as they are. */
(function () {
  if (Date.prototype.__iaaDates) return;
  var origDate = Date.prototype.toLocaleDateString, origAll = Date.prototype.toLocaleString;
  function british(locale) { return locale === undefined || locale === "en-GB" || (Array.isArray(locale) && locale[0] === "en-GB"); }
  function applies(locale, o) { return british(locale) && o && o.day && o.month; }
  function ddmmyyyy(d, o) {
    var tz = o.timeZone;
    var out = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: tz }).format(d);
    if (o.weekday) out = new Intl.DateTimeFormat("en-GB", { weekday: o.weekday, timeZone: tz }).format(d) + " " + out;
    if (o.hour || o.minute) out += " " + new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(d);
    return out;
  }
  Date.prototype.toLocaleDateString = function (locale, o) {
    if (applies(locale, o) && !isNaN(this.getTime())) return ddmmyyyy(this, o);
    return origDate.apply(this, arguments);
  };
  Date.prototype.toLocaleString = function (locale, o) {
    if (applies(locale, o) && !isNaN(this.getTime())) return ddmmyyyy(this, o);
    return origAll.apply(this, arguments);
  };
  Object.defineProperty(Date.prototype, "__iaaDates", { value: true });
})();
if (typeof module !== "undefined") module.exports = {};
