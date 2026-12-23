/* Iceland Aero Agents – Staff Portal
   Foundation: sign-in, roles, stations, navigation and admin pages.
   Runs on Neon (Managed Better Auth + Data API).
   New sections are added to the MODULES list further down. */

(function () {
  "use strict";

  const cfg = window.PORTAL_CONFIG || {};
  const root = document.getElementById("app");

  const ALL_ROLES = ["staff", "station_lead", "management"];
  const ROLE_LABELS = {
    staff: "Staff",
    station_lead: "Station lead",
    management: "Management"
  };

  const state = {
    user: null,        // signed-in Neon Auth user
    profile: null,     // row from public.profiles
    stations: [],
    signin: { step: "email", email: "" },
    message: null      // message to show on the sign-in screen
  };

  // ------------------------------------------------------------------
  // Sections of the portal. Each one lists which roles can see it.
  // ------------------------------------------------------------------
  // How the menu is grouped. Hours → Team is reached from the Hours page (management only).
  const NAV_GROUPS = [
    { label: null, items: ["home"] },
    { label: "On shift", items: ["hours", "ramp", "roster", "requests", "equipment", "maintenance"] },
    { label: "Safety", items: ["emergency", "phonebook", "reports"] },
    { label: "Information", items: ["news-briefings", "manuals-policies"] },
    { label: "My records", items: ["training-passes"] },
    { label: "Break", items: ["game"] },
    { label: "Management", items: ["management", "people-settings"] }
  ];
  // Combined menu entries (December 2026): one menu item, with tabs at the top
  // of each of its pages to move between them.
  const NAV_COMBOS = {
    "news-briefings": { title: "News & briefings", members: ["news", "briefings"] },
    "manuals-policies": { title: "Manuals & policies", members: ["manuals", "policies"] },
    "training-passes": { title: "Training & passes", members: ["training", "passes"] },
    "people-settings": { title: "People & settings", members: ["people", "stations", "backups"] }
  };
  const navIds = (id) => (NAV_COMBOS[id] ? NAV_COMBOS[id].members : [id]);
  let sectionTabs = null;   // { main, el } – tabs shown at the top of a combined page

  const MODULES = [
    {
      id: "home",
      title: "Home",
      roles: ALL_ROLES,
      render: renderHome
    },
    {
      id: "more",
      title: "More",
      roles: ALL_ROLES,
      hidden: true,            // the phone's More page: not in the computer menu or Home's list
      render: renderMore
    },
    {
      id: "emergency",
      title: "Emergency",
      description: "Emergency numbers and first actions for each station.",
      roles: ALL_ROLES,
      render: renderEmergency
    },
    {
      id: "phonebook",
      title: "Phone book",
      description: "Every number for each station: airport, authorities, fuel, de-icing and IAA.",
      roles: ALL_ROLES,
      render: renderPhonebook
    },
    {
      id: "news",
      title: "News",
      description: "Updates from management.",
      roles: ALL_ROLES,
      render: renderNews
    },
    {
      id: "briefings",
      title: "Briefings",
      description: "This week’s briefing and every issue before it.",
      roles: ALL_ROLES,
      render: renderBriefings
    },
    {
      id: "policies",
      title: "Policies",
      description: "Company policies and what they mean for you.",
      roles: ALL_ROLES,
      render: renderPolicies
    },
    {
      id: "manuals",
      title: "Manuals",
      description: "Company manuals: safety management, health and safety, and more.",
      roles: ALL_ROLES,
      render: renderManuals
    },
    {
      id: "roster",
      title: "Roster",
      description: "Who’s on today, and the full roster.",
      roles: ALL_ROLES,
      render: renderRoster
    },
    {
      id: "training",
      title: "Training",
      description: "Your courses, quizzes and certificates.",
      roles: ALL_ROLES,
      render: renderTraining
    },
    {
      id: "passes",
      title: "Passes & certificates",
      description: "Your airport passes, permits and certificates, with expiry reminders.",
      roles: ALL_ROLES,
      render: renderPasses
    },
    {
      id: "requests",
      title: "Requests",
      description: "Leave and availability, stock refills, equipment and vehicle defects.",
      roles: ALL_ROLES,
      render: renderRequests
    },
    {
      id: "hours",
      title: "Hours",
      description: "Clock in and out, lunch, and your hours each month.",
      roles: ALL_ROLES,
      render: renderHours
    },
    {
      id: "ramp",
      title: "Ramp",
      description: "Log the services you deliver on each flight.",
      roles: ALL_ROLES,
      render: renderRamp
    },
    {
      id: "equipment",
      title: "Equipment",
      description: "Where equipment is kept at each station, with important notes.",
      roles: ALL_ROLES,
      render: renderEquipment
    },
    {
      id: "maintenance",
      title: "Maintenance",
      description: "The GSE and vehicle register, maintenance log and defect requests.",
      roles: ALL_ROLES,
      // Management have this under Management → Equipment.
      show: (p) => !!p.maintenance_manager && p.role !== "management",
      render: renderMaintenance
    },
    {
      id: "reports",
      title: "Reports",
      description: "Submit and follow up internal reports.",
      roles: ALL_ROLES,
      render: renderReports
    },
    {
      id: "game",
      title: "Games",
      description: "Short aviation games for your break, with staff leaderboards.",
      roles: ALL_ROLES,
      render: renderGame
    },
    {
      id: "management",
      title: "Management",
      description: "The compliance calendar, what is overdue, and training renewals.",
      roles: ["management"],
      group: "management",
      render: renderManagement
    },
    {
      id: "people",
      title: "People",
      description: "Give staff access and set their role and station.",
      roles: ["management"],
      group: "management",
      render: renderPeople
    },
    {
      id: "stations",
      title: "Stations",
      description: "Add stations and choose which ones are active.",
      roles: ["management"],
      group: "management",
      render: renderStations
    },
    {
      id: "backups",
      title: "Backups",
      description: "The weekly copy of Notion in Google Drive.",
      roles: ["management"],
      group: "management",
      render: renderBackups
    }
  ];

  // ------------------------------------------------------------------
  // Start-up
  // ------------------------------------------------------------------
  const notConfigured =
    !cfg.neonAuthUrl || !cfg.neonDataApiUrl ||
    cfg.neonAuthUrl.indexOf("ep-XXXX") !== -1 || cfg.neonDataApiUrl.indexOf("ep-XXXX") !== -1;

  if (notConfigured || !window.NeonJS) {
    root.replaceChildren(
      messageScreen(
        "The portal isn’t connected yet",
        "Add the Neon Auth URL and Data API URL to config.js, then reload this page."
      )
    );
    return;
  }

  const db = window.NeonJS.createClient({
    auth: { url: cfg.neonAuthUrl },
    dataApi: { url: cfg.neonDataApiUrl }
  });

  init();

  async function init() {
    readReturnErrorFromUrl();
    if (restoreSignin() && !state.message) {
      state.message = { text: `Enter the code we sent to ${state.signin.email}.`, isError: false };
    }
    window.addEventListener("hashchange", render);
    await refreshSession();
  }

  async function refreshSession() {
    root.replaceChildren(h("p", { class: "boot" }, "Loading the portal…"));
    try {
      const res = await db.auth.getSession();
      state.user = sessionUser(res);
    } catch (err) {
      state.user = null;
      console.warn("Session check failed:", err);
    }
    await loadAndRender();
  }

  async function loadAndRender() {
    if (!state.user) {
      state.profile = null;
      render();
      return;
    }

    root.replaceChildren(h("p", { class: "boot" }, "Loading your details…"));

    // Returns the person's profile, creating it on their first visit.
    const profileRes = await db.rpc("claim_profile");
    if (profileRes.error) {
      const msg = profileRes.error.message || "";
      if (/no invitation/i.test(msg)) {
        await renderRequestAccess();
      } else if (/not verified/i.test(msg)) {
        root.replaceChildren(
          messageScreen(
            "Confirm your email address",
            "Sign out, then sign in again with a one-time code sent to your email.",
            signOutButton("Sign out")
          )
        );
      } else {
        root.replaceChildren(
          messageScreen("Your details couldn’t be loaded", msg || "Try reloading the page.", signOutButton())
        );
      }
      return;
    }

    state.profile = Array.isArray(profileRes.data) ? profileRes.data[0] : profileRes.data;

    const stationsRes = await db.from("stations").select("*").order("sort_order").order("code");
    if (stationsRes.error) {
      root.replaceChildren(
        messageScreen("Your details couldn’t be loaded", stationsRes.error.message, signOutButton())
      );
      return;
    }
    state.stations = stationsRes.data || [];
    render();
  }

  // ------------------------------------------------------------------
  // Asking for access (signed in, but not invited)
  // ------------------------------------------------------------------
  async function renderRequestAccess(sentNow) {
    const [reqRes, stRes] = await Promise.all([
      db.from("access_requests").select("*").eq("user_id", state.user.id).order("created_at", { ascending: false }),
      db.from("stations").select("*").order("sort_order").order("code")
    ]);
    state.stations = stRes.data || [];
    const latest = (reqRes.data || [])[0];

    if (latest && latest.status === "pending") {
      root.replaceChildren(
        messageScreen(
          sentNow ? "Request sent" : "Your request is waiting",
          `Management has been asked to give ${latest.email} access to the staff portal. You’ll get an email when it’s approved. Then open the portal again.`,
          h("div", { class: "row" },
            h("button", { class: "btn", type: "button", onclick: function () { refreshSession(); } }, "Check again"),
            signOutButton("Sign out"))
        )
      );
      return;
    }

    const name = h("input", { id: "ra-name", type: "text", autocomplete: "name", required: true, value: (state.user.name || "").trim() });
    const stations = stationPicker([], "Stations you work at", true);
    const job = h("input", { id: "ra-job", type: "text", placeholder: "e.g. ramp agent, operations officer" });
    const message = h("textarea", { id: "ra-message", rows: "3", placeholder: "Anything that helps management recognise you" });
    const status = h("p", { class: "status", role: "status" });
    const submit = h("button", { class: "btn", type: "submit" }, "Request access");

    root.replaceChildren(
      h(
        "div",
        { class: "signin" },
        h("img", { class: "signin-logo", src: "logo.svg", alt: cfg.companyName, width: "260", height: "85" }),
        h(
          "div",
          { class: "signin-card" },
          h("div", { class: "signin-head" }, h("h1", null, "Request access")),
          h("p", null, `You’re signed in as ${state.user.email}, which hasn’t been given access yet. Send a request and management will review it.`),
          latest && latest.status === "declined"
            ? h("p", { class: "notice" }, "Your last request was declined. Contact management if you think that was a mistake.")
            : null,
          h(
            "form",
            {
              onsubmit: async function (e) {
                e.preventDefault();
                if (!name.value.trim()) { setStatus(status, "Enter your full name.", true); name.focus(); return; }
                submit.disabled = true;
                setStatus(status, "Sending…");
                const ins = await db.from("access_requests").insert({
                  user_id: state.user.id,
                  email: state.user.email,
                  full_name: name.value.trim(),
                  station_codes: stations.values(),
                  job: job.value.trim() || null,
                  message: message.value.trim() || null
                }).select("id").single();
                if (ins.error) {
                  submit.disabled = false;
                  setStatus(status, /duplicate|one_pending/i.test(ins.error.message) ? "You’ve already sent a request." : ins.error.message, true);
                  return;
                }
                try {
                  await fetch("/api/access-notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: ins.data.id }) });
                } catch (err) {
                  // management is still emailed by the 10-minute check
                }
                renderRequestAccess(true);
              }
            },
            h("div", { class: "field" }, h("label", { for: "ra-name" }, "Full name"), name),
            h("div", { class: "field" }, h("span", { class: "field-label" }, "Stations you work at"), stations.node),
            h("div", { class: "field" }, h("label", { for: "ra-job" }, "Job"), job),
            h("div", { class: "field" }, h("label", { for: "ra-message" }, "Message (optional)"), message),
            submit
          ),
          status,
          signOutButton("Sign out")
        )
      )
    );
    name.focus();
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  function render() {
    if (!state.user) {
      root.replaceChildren(renderSignIn());
      document.title = `Sign in – ${cfg.portalName} – ${cfg.companyName}`;
      return;
    }

    if (!state.profile) {
      root.replaceChildren(
        messageScreen(
          "Your account is being set up",
          "Reload the page in a moment. If this message stays, ask management to check your access.",
          signOutButton()
        )
      );
      return;
    }

    if (!state.profile.active) {
      root.replaceChildren(
        messageScreen(
          "Your access is paused",
          "Contact management if you need access to the staff portal.",
          signOutButton()
        )
      );
      return;
    }

    const allowed = MODULES.filter((m) => m.roles.indexOf(state.profile.role) !== -1 && (!m.show || m.show(state.profile)));
    const route = currentRoute();
    const mod = allowed.find((m) => m.id === route) || allowed[0];
    if (mod.id !== route) history.replaceState(null, "", "#/" + mod.id);

    const main = h("main", { class: "main", id: "main", tabindex: "-1" });
    root.replaceChildren(renderShell(mod, allowed, main));
    document.title = `${mod.title} – ${cfg.portalName} – ${cfg.companyName}`;

    Promise.resolve(mod.render(main)).catch(function (err) {
      fill(main, pageHead(mod.title), h("p", { class: "status is-error" }, "This page couldn’t load: " + err.message));
    });
  }

  // Day / Night: "auto" follows the device; Day or Night is remembered on this device.
  function themeSwitch() {
    let current = "auto";
    try { current = localStorage.getItem("iaa-theme") || "auto"; } catch (e) { current = "auto"; }
    const set = (t) => {
      try { if (t === "auto") localStorage.removeItem("iaa-theme"); else localStorage.setItem("iaa-theme", t); } catch (e) { /* storage off */ }
      if (t === "auto") document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", t);
      group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.t === t)));
    };
    const group = h("div", { class: "seg", role: "group", "aria-label": "Appearance" },
      [["auto", "Auto"], ["light", "Day"], ["dark", "Night"]].map(([t, label]) =>
        h("button", { type: "button", "data-t": t, "aria-pressed": String(t === current), onclick: () => set(t) }, label)));
    return h("div", { class: "theme-switch" }, h("p", { class: "nav-group" }, "Appearance"), group);
  }

  function renderShell(activeModule, modules, main) {
    const myStations = state.profile.station_codes || [];
    const activeStations = state.stations.filter((s) => s.active);

    const board = h(
      "ul",
      { class: "station-board", "aria-label": "Stations" },
      activeStations.map((s) =>
        h(
          "li",
          {
            class: "plate" + (myStations.indexOf(s.code) !== -1 ? " is-home" : ""),
            title: myStations.indexOf(s.code) !== -1 ? `${s.name} – your station` : s.name
          },
          s.code
        )
      )
    );

    // The menu, in groups. Pages not listed in a group are shown at the end.
    const link = (href, title, current) =>
      h("li", null, h("a", { href: href, "aria-current": current ? "page" : null }, title));
    const listed = {};
    NAV_GROUPS.forEach((g) => g.items.forEach((id) => navIds(id).forEach((x) => { listed[x] = true; })));
    // Tabs for a combined entry, shown at the top of each of its pages.
    sectionTabs = null;
    Object.keys(NAV_COMBOS).forEach((key) => {
      const c = NAV_COMBOS[key];
      if (c.members.indexOf(activeModule.id) === -1) return;
      const have = c.members.map((id) => modules.find((x) => x.id === id)).filter(Boolean);
      if (have.length < 2) return;
      sectionTabs = { main: main, el: h("nav", { class: "tabs section-tabs", "aria-label": c.title },
        have.map((m) => h("a", { href: "#/" + m.id, "aria-current": m.id === activeModule.id ? "page" : null }, m.title))) };
    });
    const sections = NAV_GROUPS.map((g) => {
      const items = g.items.map((id) => {
        const c = NAV_COMBOS[id];
        if (c) {
          const have = c.members.map((x) => modules.find((m) => m.id === x)).filter(Boolean);
          if (!have.length) return null;
          return link("#/" + have[0].id, have.length > 1 ? c.title : have[0].title, c.members.indexOf(activeModule.id) !== -1);
        }
        const m = modules.find((x) => x.id === id);
        return m ? link("#/" + m.id, m.title, m.id === activeModule.id) : null;
      }).filter(Boolean);
      if (!items.length) return null;
      return h("div", { class: "nav-section" }, g.label ? h("p", { class: "nav-group" }, g.label) : null, h("ul", null, items));
    });
    const others = modules.filter((m) => !listed[m.id] && !m.hidden);
    if (others.length) {
      sections.push(h("div", { class: "nav-section" }, h("ul", null, others.map((m) => link("#/" + m.id, m.title, m.id === activeModule.id)))));
    }
    // The logo at the top of the menu: navy lettering by day, white at night.
    const logos = (cls) => [
      h("img", { class: cls + " logo-day", src: "logo-on-light.svg", alt: cfg.companyName, width: "128", height: "42" }),
      h("img", { class: cls + " logo-night", src: "logo.svg", alt: "", width: "128", height: "42" })
    ];
    const navBrand = h("a", { class: "nav-brand", href: "#/home", "aria-label": `${cfg.companyName} ${cfg.portalName} – Home` }, logos("brand-logo"));
    const nav = h("nav", { class: "sidenav", "aria-label": "Portal sections" }, navBrand, sections, themeSwitch());

    const topbar = h(
      "header",
      { class: "topbar" },
      h(
        "a",
        { class: "brand", href: "#/home", "aria-label": `${cfg.companyName} ${cfg.portalName} – Home` },
        logos("brand-logo"),
        h("span", { class: "brand-portal" }, cfg.portalName)
      ),
      board,
      (function () {
        // Next arrival and next departure at your airports (ticker.js).
        const t = h("div", { class: "flight-ticker", role: "region", "aria-label": "Next flights" });
        if (window.IAATicker) window.IAATicker.mount(t, sectionCtx());
        return t;
      })(),
      h(
        "div",
        { class: "user-menu" },
        h("span", { class: "user-name" }, displayName(), h("span", { class: "user-role" }, ROLE_LABELS[state.profile.role])),
        signOutButton()
      )
    );

    // Phones: a bottom bar with the four most-used pages and More.
    const inBar = [["home", "Home"], ["hours", "Hours"], ["ramp", "Ramp"], ["roster", "Roster"]].filter(([id]) => modules.some((m) => m.id === id));
    const onBar = inBar.some(([id]) => id === activeModule.id);
    const bottom = h("nav", { class: "bottom-bar", "aria-label": "Main" },
      inBar.map(([id, label]) => h("a", { href: "#/" + id, "aria-current": id === activeModule.id ? "page" : null }, barIcon(id), h("span", null, label))),
      h("a", { href: "#/more", "aria-current": onBar ? null : "page" }, barIcon("more"), h("span", null, "More")));

    return h("div", { class: "shell", "data-page": activeModule.id }, topbar, nav, main, bottom);
  }

  // ---------- Sign-in ----------

  // The sign-in step is remembered for 10 minutes, so switching to the email
  // app to read the code (which often reloads the page on phones) doesn't
  // send people back to the start.
  function saveSignin() {
    const SIGNIN_KEY = "iaa-portal-signin";
    try {
      if (state.signin.step === "code") localStorage.setItem(SIGNIN_KEY, JSON.stringify({ email: state.signin.email, at: Date.now() }));
      else localStorage.removeItem(SIGNIN_KEY);
    } catch (e) { /* storage off */ }
  }
  function restoreSignin() {
    const SIGNIN_KEY = "iaa-portal-signin";
    try {
      const saved = JSON.parse(localStorage.getItem(SIGNIN_KEY) || "null");
      if (saved && saved.email && Date.now() - saved.at < 10 * 60000) {
        state.signin = { step: "code", email: saved.email };
        return true;
      }
      localStorage.removeItem(SIGNIN_KEY);
    } catch (e) { /* storage off */ }
    return false;
  }

  function renderSignIn() {
    const methods = Array.isArray(cfg.signInMethods) && cfg.signInMethods.length ? cfg.signInMethods : ["email"];
    const status = h("p", { class: "status", role: "status" });
    if (state.message) {
      setStatus(status, state.message.text, state.message.isError, !state.message.isError);
      state.message = null;
    }

    const parts = [];

    if (methods.indexOf("google") !== -1 && state.signin.step === "email") {
      parts.push(
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: async function (e) {
              e.currentTarget.disabled = true;
              const { error } = await db.auth.signIn.social({ provider: "google", callbackURL: redirectUrl() });
              if (error) {
                e.currentTarget.disabled = false;
                setStatus(status, error.message, true);
              }
            }
          },
          "Sign in with Google"
        )
      );
      if (methods.indexOf("email") !== -1) parts.push(h("p", { class: "divider" }, "or"));
    }

    if (methods.indexOf("email") !== -1) {
      parts.push(state.signin.step === "code" ? codeForm(status)
        : state.signin.step === "reset" ? resetForm(status)
        : passwordForm(status));
    }

    return h(
      "div",
      { class: "signin" },
      h("img", { class: "signin-logo", src: "logo.svg", alt: cfg.companyName, width: "260", height: "85" }),
      h(
        "div",
        { class: "signin-card" },
        h("div", { class: "signin-head" }, h("h1", null, cfg.portalName)),
        h("p", null, "Training, reports and station information for Iceland Aero Agents staff. Sign in with the email address management invited."),
        parts,
        status
      )
    );
  }

  // Shared accounts that sign in with an emailed code only – never a password.
  const CODE_ONLY = ["admin@iaa.is", "ops@iaa.is"];
  const isCodeOnly = (email) => CODE_ONLY.indexOf(String(email || "").trim().toLowerCase()) !== -1;

  // Sign in with email and password (December 2026). Setting a password the first
  // time and resetting a forgotten one both use a 6-digit code sent to the email.
  function passwordForm(status) {
    const email = h("input", { id: "signin-email", type: "email", name: "email", autocomplete: "username", required: true, placeholder: "you@example.com", value: state.signin.email });
    const pw = h("input", { id: "signin-password", type: "password", name: "password", autocomplete: "current-password", required: true });
    const submit = h("button", { class: "btn", type: "submit" }, "Sign in");
    const address = () => email.value.trim().toLowerCase();
    async function sendCode(type, button) {
      if (!address()) { setStatus(status, "Enter your email first.", true); email.focus(); return; }
      button.disabled = true; setStatus(status, "Sending…");
      const { error } = await db.auth.emailOtp.sendVerificationOtp({ email: address(), type: type });
      button.disabled = false;
      if (error) { setStatus(status, friendlyAuthError(error), true); return; }
      state.signin = { step: type === "forget-password" ? "reset" : "code", email: address() };
      saveSignin();
      state.message = { text: `We sent a 6-digit code to ${address()}. It can take a minute to arrive.`, isError: false };
      render();
    }
    const forgot = h("button", { class: "linkish", type: "button" }, "Forgot your password, or setting one for the first time?");
    forgot.addEventListener("click", () => sendCode(isCodeOnly(address()) ? "sign-in" : "forget-password", forgot));
    const codeInstead = h("button", { class: "linkish", type: "button" }, "Email me a sign-in code instead");
    codeInstead.addEventListener("click", () => sendCode("sign-in", codeInstead));
    const pwField = h("div", { class: "field" }, h("label", { for: "signin-password" }, "Password"), pw);
    const sharedNote = h("p", { class: "fineprint", hidden: true }, "This is a shared account: it signs in with a code emailed to the address, not a password.");
    const fit = () => {
      const shared = isCodeOnly(address());
      pwField.hidden = shared; pw.required = !shared; forgot.hidden = shared; codeInstead.hidden = shared; sharedNote.hidden = !shared;
      submit.textContent = shared ? "Email me a sign-in code" : "Sign in";
    };
    email.addEventListener("input", fit);
    setTimeout(fit, 0);
    return h("form", {
        onsubmit: async function (e) {
          e.preventDefault();
          if (isCodeOnly(address())) { sendCode("sign-in", submit); return; }
          if (!address() || !pw.value) return;
          submit.disabled = true; setStatus(status, "Signing in…");
          const { error } = await db.auth.signIn.email({ email: address(), password: pw.value });
          submit.disabled = false;
          if (error) { setStatus(status, friendlyAuthError(error), true); return; }
          state.signin = { step: "email", email: "" }; saveSignin();
          await refreshSession();
          if (!state.user) setStatus(status, "You were signed in, but this browser didn’t keep it. Open the portal in Safari or Chrome and try again.", true);
        }
      },
      h("div", { class: "field" }, h("label", { for: "signin-email" }, "Email"), email),
      pwField, sharedNote,
      submit,
      h("div", { class: "signin-links" }, forgot, codeInstead));
  }

  // Enter the emailed code and a new password, then sign in with it.
  function resetForm(status) {
    const code = h("input", { id: "reset-code", type: "text", inputmode: "numeric", autocomplete: "one-time-code", required: true, maxlength: "10", placeholder: "123456" });
    const pw1 = h("input", { id: "reset-pw1", type: "password", autocomplete: "new-password", required: true });
    const pw2 = h("input", { id: "reset-pw2", type: "password", autocomplete: "new-password", required: true });
    const submit = h("button", { class: "btn", type: "submit" }, "Save password and sign in");
    const resend = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Send a new code");
    resend.addEventListener("click", async () => {
      resend.disabled = true;
      const { error } = await db.auth.emailOtp.sendVerificationOtp({ email: state.signin.email, type: "forget-password" });
      resend.disabled = false;
      if (error) setStatus(status, friendlyAuthError(error), true); else setStatus(status, "We sent a new code. Use the newest email.", false, true);
    });
    const back = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Back");
    back.addEventListener("click", () => { state.signin = { step: "email", email: state.signin.email }; saveSignin(); render(); });
    setTimeout(() => code.focus(), 0);
    return h("form", {
        onsubmit: async function (e) {
          e.preventDefault();
          const otp = code.value.replace(/\s+/g, "");
          if (pw1.value.length < 8) { setStatus(status, "Use at least 8 characters for your password.", true); return; }
          if (pw1.value !== pw2.value) { setStatus(status, "The two passwords don’t match.", true); return; }
          const email = state.signin.email;
          if (isCodeOnly(email)) { setStatus(status, "This shared account doesn’t use a password. Use a sign-in code.", true); return; }
          submit.disabled = true; setStatus(status, "Saving your password…");
          const r = await db.auth.emailOtp.resetPassword({ email: email, otp: otp, password: pw1.value });
          if (r.error) { submit.disabled = false; setStatus(status, friendlyAuthError(r.error), true); return; }
          const s2 = await db.auth.signIn.email({ email: email, password: pw1.value });
          submit.disabled = false;
          state.signin = { step: "email", email: email }; saveSignin();
          if (s2.error) { state.message = { text: "Your password is saved. Sign in with it now.", isError: false }; render(); return; }
          state.signin = { step: "email", email: "" }; saveSignin();
          await refreshSession();
        }
      },
      h("p", null, `Enter the code we sent to ${state.signin.email}, then choose a password (at least 8 characters).`),
      h("div", { class: "field" }, h("label", { for: "reset-code" }, "Code from the email"), code),
      h("div", { class: "field" }, h("label", { for: "reset-pw1" }, "New password"), pw1),
      h("div", { class: "field" }, h("label", { for: "reset-pw2" }, "New password again"), pw2),
      submit,
      h("div", { class: "row" }, resend, back));
  }

  function emailForm(status, quiet) {
    const email = h("input", {
      id: "signin-email",
      type: "email",
      name: "email",
      autocomplete: "email",
      required: true,
      placeholder: "you@example.com",
      value: state.signin.email
    });
    const submit = h("button", { class: quiet ? "btn btn-quiet" : "btn", type: "submit" }, "Email me a sign-in code");

    return h(
      "form",
      {
        onsubmit: async function (e) {
          e.preventDefault();
          const address = email.value.trim().toLowerCase();
          if (!address) return;
          submit.disabled = true;
          setStatus(status, "Sending…");
          const { error } = await db.auth.emailOtp.sendVerificationOtp({ email: address, type: "sign-in" });
          submit.disabled = false;
          if (error) {
            setStatus(status, friendlyAuthError(error), true);
            return;
          }
          state.signin = { step: "code", email: address };
          saveSignin();
          state.message = { text: `We sent a 6-digit code to ${address}. It can take a minute to arrive.`, isError: false };
          render();
        }
      },
      h("div", { class: "field" }, h("label", { for: "signin-email" }, "Email"), email),
      submit
    );
  }

  function codeForm(status) {
    const code = h("input", {
      id: "signin-code",
      type: "text",
      name: "one-time-code",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      required: true,
      maxlength: "10",
      placeholder: "123456"
    });
    const submit = h("button", { class: "btn", type: "submit" }, "Sign in");

    const resend = h(
      "button",
      {
        class: "btn btn-quiet btn-small",
        type: "button",
        onclick: async function () {
          resend.disabled = true;
          const { error } = await db.auth.emailOtp.sendVerificationOtp({ email: state.signin.email, type: "sign-in" });
          resend.disabled = false;
          if (error) setStatus(status, friendlyAuthError(error), true);
          else setStatus(status, "We sent a new code. Use the newest email.", false, true);
        }
      },
      "Send a new code"
    );

    const back = h(
      "button",
      {
        class: "btn btn-quiet btn-small",
        type: "button",
        onclick: function () {
          state.signin = { step: "email", email: state.signin.email };
          saveSignin();
          render();
        }
      },
      "Use a different email"
    );

    setTimeout(function () { code.focus(); }, 0);

    return h(
      "form",
      {
        onsubmit: async function (e) {
          e.preventDefault();
          const otp = code.value.replace(/\s+/g, "");
          if (!otp) return;
          submit.disabled = true;
          setStatus(status, "Checking the code…");
          const { error } = await db.auth.signIn.emailOtp({ email: state.signin.email, otp: otp });
          submit.disabled = false;
          if (error) {
            setStatus(status, friendlyAuthError(error), true);
            return;
          }
          const address = state.signin.email;
          state.signin = { step: "email", email: "" };
          saveSignin();
          await refreshSession();
          if (!state.user) {
            // The code was accepted but the browser didn't keep the sign-in.
            state.signin = { step: "email", email: address };
            state.message = {
              text: "Your code was correct, but this browser didn’t keep you signed in. This usually happens inside an email or social app. Open the portal in Safari or Chrome and sign in again.",
              isError: true
            };
            render();
          }
        }
      },
      h("div", { class: "field" }, h("label", { for: "signin-code" }, "Code from the email"), code),
      h("p", { class: "fineprint" }, "Use the code from the newest email: asking for a new code cancels the old one."),
      submit,
      h("div", { class: "row" }, resend, back)
    );
  }

  // ---------- Home ----------

  // Line icons for the phone's bottom bar (SVG, built with the SVG namespace).
  function barIcon(name) {
    const P = {
      home: "M3 11 12 4l9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
      hours: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
      ramp: "M2 16l20-6-2-3-6 2-5-5H7l3 6-5 1.5L3 9H1l1 7z",
      roster: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4",
      more: "M5 12h.01M12 12h.01M19 12h.01"
    };
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    [["width", "24"], ["height", "24"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", name === "more" ? "3.2" : "1.9"],
      ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]].forEach(([k, v]) => svg.setAttribute(k, v));
    const path = document.createElementNS(NS, "path"); path.setAttribute("d", P[name] || P.more); svg.appendChild(path);
    return svg;
  }

  // The phone's More page: the rest of the menu, your details, Day/Night and Sign out.
  function renderMore(main) {
    const p = state.profile;
    const allowed = MODULES.filter((m) => !m.hidden && m.roles.indexOf(p.role) !== -1 && (!m.show || m.show(p)));
    const onBar = ["home", "hours", "ramp", "roster"];
    const groups = NAV_GROUPS.map((g) => {
      const items = g.items.filter((id) => onBar.indexOf(id) === -1).map((id) => {
        const c = NAV_COMBOS[id];
        const have = navIds(id).map((x) => allowed.find((m) => m.id === x)).filter(Boolean);
        if (!have.length) return null;
        return h("a", { class: "more-row", href: "#/" + have[0].id }, c && have.length > 1 ? c.title : have[0].title, h("span", { "aria-hidden": "true" }, "›"));
      }).filter(Boolean);
      return items.length ? h("div", { class: "more-group" }, g.label ? h("p", { class: "nav-group" }, g.label) : null, h("div", { class: "panel more-list" }, items)) : null;
    }).filter(Boolean);
    const initials = String(p.full_name || p.email || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    const me = h("section", { class: "panel more-me" },
      h("div", { class: "more-me-top" }, h("span", { class: "person-avatar", "aria-hidden": "true" }, initials),
        h("div", null, h("b", null, p.full_name || p.email), h("span", { class: "sub" }, [ROLE_LABELS[p.role], (p.station_codes || []).join(" · ")].filter(Boolean).join(" · ")))),
      themeSwitch(), signOutButton());
    fill(main, pageHead("More"), groups, me);
  }

  // A "Needs attention" row: "2 management actions are overdue" becomes
  // "Management actions are overdue" with a count badge (red when overdue).
  function attnItem(href, text) {
    const m = /^(\d+)\s+(.+)$/.exec(String(text));
    if (!m) return h("li", null, h("a", { href: href }, text, h("span", { class: "chip chip-none count", "aria-hidden": "true" }, "›")));
    const label = m[2].charAt(0).toUpperCase() + m[2].slice(1);
    const bad = /overdue|expired|now|failed|declined/i.test(m[2]);
    return h("li", null, h("a", { href: href, "aria-label": text }, label,
      h("span", { class: "chip count " + (bad ? "chip-sev-high" : "chip-status-new") }, m[1])));
  }

  async function renderHome(main) {
    const p = state.profile;
    const myStations = (p.station_codes || []).map((code) => {
      const st = state.stations.find((s) => s.code === code);
      return st ? `${st.code} – ${st.name}` : code;
    });
    const navOrder = [].concat.apply([], NAV_GROUPS.map((g) => [].concat.apply([], g.items.map(navIds))));
    const rank = (id) => { const i = navOrder.indexOf(id); return i === -1 ? 999 : i; };
    const sections = MODULES.filter((m) => m.id !== "home" && !m.hidden && m.roles.indexOf(p.role) !== -1 && (!m.show || m.show(p)))
      .sort((a, b) => rank(a.id) - rank(b.id));

    const nameInput = h("input", { id: "my-name", type: "text", autocomplete: "name", value: p.full_name || "" });
    const titleInput = h("input", { id: "my-title", type: "text", autocomplete: "organization-title", value: p.job_title || "", placeholder: "e.g. Operations Officer" });
    const nameStatus = h("p", { class: "status", role: "status" });
    const nameSave = h("button", { class: "btn", type: "submit" }, "Save details");

    let latest = null;
    let roster = null;
    let attention = null;
    let toRead = null;
    let clockCard = null;
    const rerenderHome = function () { renderHome(main); };
    await Promise.all([
      (async function () { if (window.IAANews) { try { latest = await window.IAANews.homePanel(sectionCtx()); } catch (e) { latest = null; } } })(),
      (async function () { if (window.IAARoster) { try { roster = await window.IAARoster.homePanel(sectionCtx(), rerenderHome); } catch (e) { roster = null; } } })(),
      (async function () { attention = await attentionPanel(); })(),
      (async function () { if (window.IAAClock) { try { clockCard = await window.IAAClock.homePanel(sectionCtx(), rerenderHome); } catch (e) { clockCard = null; } } })(),
      (async function () { if (window.IAADocuments) { try { toRead = await window.IAADocuments.homePanel(sectionCtx()); } catch (e) { toRead = null; } } })()
    ]);

    const hour = Number(new Date().toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Atlantic/Reykjavik" }));
    const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const todayIso = new Date().toLocaleDateString("en-CA", { timeZone: "Atlantic/Reykjavik" });
    const rot = window.IAARotation ? window.IAARotation.colour(todayIso) : null;
    const hero = h("section", { class: "panel home-hero", "aria-labelledby": "hero-h" },
      h("div", { class: "hero-text" },
        h("h1", { id: "hero-h" }, greet + ", " + firstName()),
        h("p", { class: "hero-date" }, new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Atlantic/Reykjavik" }),
          rot ? h("span", { class: "rot-chip rot-" + rot }, window.IAARotation.label[rot] + " shift") : null)),
      clockCard);
    fill(
      main,
      hero,
      h("div", { class: "home-grid" }, window.IAATicker && window.IAATicker.card ? window.IAATicker.card(sectionCtx()) : null, roster, attention, toRead, latest),

      !myStations.length
        ? h("p", { class: "notice" }, "You haven’t been given a station yet. Management will add you to one.")
        : null,

      h(
        "section",
        { class: "panel", "aria-labelledby": "sections-h" },
        h("h2", { id: "sections-h" }, "Sections"),
        h(
          "ul",
          { class: "section-list" },
          sections.map((m) =>
            h(
              "li",
              null,
              h(
                "a",
                { href: "#/" + m.id },
                h("span", { class: "section-title" }, m.title),
                h("span", { class: "section-desc" }, m.description)
              )
            )
          )
        )
      ),

      h(
        "section",
        { class: "panel", "aria-labelledby": "me-h" },
        h("h2", { id: "me-h" }, "Your details"),
        h(
          "dl",
          { class: "facts" },
          h("dt", null, "Email"), h("dd", null, p.email),
          h("dt", null, "Role"), h("dd", null, ROLE_LABELS[p.role]),
          h("dt", null, myStations.length > 1 ? "Stations" : "Station"), h("dd", null, myStations.length ? myStations.join(", ") : "Not assigned")
        ),
        p.role === "management"
          ? h("p", { class: "fineprint" }, "Your name and job title are printed on the training certificates you sign off.")
          : null,
        h(
          "form",
          {
            class: "row",
            onsubmit: async function (e) {
              e.preventDefault();
              const name = nameInput.value.trim();
              const title = titleInput.value.trim();
              nameSave.disabled = true;
              const { error } = await db.from("profiles").update({ full_name: name || null, job_title: title || null }).eq("id", p.id);
              nameSave.disabled = false;
              if (error) {
                setStatus(nameStatus, error.message, true);
              } else {
                state.profile.full_name = name || null;
                state.profile.job_title = title || null;
                setStatus(nameStatus, "Details saved.", false, true);
              }
            }
          },
          h("div", { class: "field" }, h("label", { for: "my-name" }, "Your name"), nameInput),
          h("div", { class: "field" }, h("label", { for: "my-title" }, "Job title"), titleInput),
          nameSave
        ),
        nameStatus,
        isCodeOnly(p.email) ? null : passwordBox(p.email)
      )
    );
  }

  // Set or change your password: a code is emailed to you first, so only the
  // owner of the email can change it.
  function passwordBox(email) {
    const msg = h("p", { class: "status", role: "status" });
    const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "10", placeholder: "123456", "aria-label": "Code from the email" });
    const pw1 = h("input", { type: "password", autocomplete: "new-password", "aria-label": "New password" });
    const pw2 = h("input", { type: "password", autocomplete: "new-password", "aria-label": "New password again" });
    const save = h("button", { class: "btn", type: "button" }, "Save password");
    const step2 = h("div", { class: "pw-step", hidden: true },
      h("div", { class: "field" }, h("label", null, "Code from the email"), code),
      h("div", { class: "field" }, h("label", null, "New password (at least 8 characters)"), pw1),
      h("div", { class: "field" }, h("label", null, "New password again"), pw2), save);
    const send = h("button", { class: "btn btn-quiet", type: "button" }, "Email me a code");
    send.addEventListener("click", async () => {
      send.disabled = true; setStatus(msg, "Sending…");
      const { error } = await db.auth.emailOtp.sendVerificationOtp({ email: email, type: "forget-password" });
      send.disabled = false;
      if (error) { setStatus(msg, friendlyAuthError(error), true); return; }
      step2.hidden = false; send.textContent = "Send a new code";
      setStatus(msg, `We sent a 6-digit code to ${email}.`, false, true); code.focus();
    });
    save.addEventListener("click", async () => {
      if (pw1.value.length < 8) { setStatus(msg, "Use at least 8 characters for your password.", true); return; }
      if (pw1.value !== pw2.value) { setStatus(msg, "The two passwords don’t match.", true); return; }
      save.disabled = true; setStatus(msg, "Saving…");
      const r = await db.auth.emailOtp.resetPassword({ email: email, otp: code.value.replace(/\s+/g, ""), password: pw1.value });
      if (r.error) { save.disabled = false; setStatus(msg, friendlyAuthError(r.error), true); return; }
      await db.auth.signIn.email({ email: email, password: pw1.value });   // stay signed in on this device
      save.disabled = false; step2.hidden = true; code.value = pw1.value = pw2.value = "";
      setStatus(msg, "Password saved. Next time you can sign in with your email and this password.", false, true);
    });
    return h("details", { class: "pw-box" }, h("summary", null, "Set or change your password"),
      h("p", { class: "fineprint" }, "We email you a code first, so only you can change it."), send, step2, msg);
  }

  // Shared helpers handed to the section files (training.js, reports.js, briefings.js).
  function sectionCtx() {
    return { db: db, state: state, h: h, fill: fill, pageHead: pageHead, setStatus: setStatus, logEvent: logEvent };
  }

  function sectionMissing(main, title) {
    fill(main, pageHead(title), h("p", { class: "notice" }, "This section’s files didn’t load. Reload the page."));
  }

  async function renderPolicies(main) {
    if (!window.IAADocuments) return sectionMissing(main, "Policies");
    return window.IAADocuments.renderPolicies(main, sectionCtx());
  }

  async function renderEmergency(main) {
    if (!window.IAADocuments) return sectionMissing(main, "Emergency");
    return window.IAADocuments.renderEmergency(main, sectionCtx());
  }
  async function renderPhonebook(main) {
    if (!window.IAADocuments || !window.IAADocuments.renderPhonebook) return sectionMissing(main, "Phone book");
    return window.IAADocuments.renderPhonebook(main, sectionCtx());
  }

  async function renderManagement(main) {
    if (!window.IAAManagement) return sectionMissing(main, "Management");
    return window.IAAManagement.render(main, sectionCtx());
  }

  async function renderManuals(main) {
    if (!window.IAAManuals) return sectionMissing(main, "Manuals");
    return window.IAAManuals.render(main, sectionCtx());
  }

  async function renderNews(main) {
    if (!window.IAANews) return sectionMissing(main, "News");
    return window.IAANews.render(main, sectionCtx());
  }

  async function renderEquipment(main) {
    if (!window.IAAEquipment) return sectionMissing(main, "Equipment");
    return window.IAAEquipment.render(main, sectionCtx());
  }

  async function renderHours(main) {
    if (!window.IAAClock) return sectionMissing(main, "Hours");
    return window.IAAClock.render(main, sectionCtx());
  }

  async function renderRamp(main) {
    if (!window.IAARamp) return sectionMissing(main, "Ramp");
    return window.IAARamp.render(main, sectionCtx());
  }

  async function renderGame(main) {
    if (!window.IAAGame) return sectionMissing(main, "Games");
    return window.IAAGame.render(main, sectionCtx());
  }

  async function renderRoster(main) {
    if (!window.IAARoster || !window.IAARosterParse) return sectionMissing(main, "Roster");
    return window.IAARoster.render(main, sectionCtx());
  }

  async function renderPasses(main) {
    if (!window.IAAPasses) return sectionMissing(main, "Passes & certificates");
    return window.IAAPasses.render(main, sectionCtx());
  }

  // Maintenance Manager: the GSE and vehicle register without the rest of Management.
  async function renderMaintenance(main) {
    if (!window.IAAFleet) return sectionMissing(main, "Maintenance");
    const ctx = sectionCtx();
    const draw = async function () {
      const body = await window.IAAFleet.view(ctx, main, draw);
      fill(main,
        pageHead("Maintenance", "The GSE and vehicle register and maintenance log for every station."),
        h("div", { class: "row" },
          h("a", { class: "btn btn-quiet btn-small", href: "#/equipment" }, "Equipment"),
          h("a", { class: "btn btn-quiet btn-small", href: "#/requests/service" }, "Defect and equipment requests")),
        body);
    };
    return draw();
  }

  async function renderRequests(main) {
    if (!window.IAARequests) return sectionMissing(main, "Requests");
    return window.IAARequests.render(main, sectionCtx());
  }

  // Maintenance Manager: equipment due or overdue, and open defect and equipment requests.
  async function maintenanceAttention(first) {
    const items = (first || []).slice();
    try {
      if (window.IAAFleet) (await window.IAAFleet.attention(db)).forEach((t) => items.push(["#/maintenance", t]));
      const r = await db.from("service_requests").select("id, kind, urgency").in("status", ["open", "in_progress"]).in("kind", ["vehicle_defect", "equipment"]);
      const open = r.data || [];
      const defects = open.filter((x) => x.kind === "vehicle_defect").length, equip = open.length - defects;
      if (defects) items.push(["#/requests/service", `${defects} vehicle defect ${defects === 1 ? "request" : "requests"} open`]);
      if (equip) items.push(["#/requests/service", `${equip} equipment ${equip === 1 ? "request" : "requests"} open`]);
    } catch (e) { return null; }
    if (!items.length) return null;
    return h("section", { class: "panel panel-attention", "aria-labelledby": "attn-h" },
      h("h2", { id: "attn-h" }, "Needs attention"),
      h("ul", { class: "attention-list" }, items.map((i) => attnItem(i[0], i[1]))));
  }

  // Management: one line per thing waiting for them.
  async function attentionPanel() {
    let swapItems = [];
    if (window.IAASwaps) { try { swapItems = await window.IAASwaps.attention(sectionCtx()); } catch (e) { swapItems = []; } }
    if (state.profile.role !== "management") {
      if (state.profile.maintenance_manager) return maintenanceAttention(swapItems.map((t) => ["#/requests/swaps", t]));
      if (!swapItems.length) return null;
      return h("section", { class: "panel panel-attention", "aria-labelledby": "attn-h" },
        h("h2", { id: "attn-h" }, "Needs attention"),
        h("ul", { class: "attention-list" }, swapItems.map((t) => attnItem("#/requests/swaps", t))));
    }
    const items = swapItems.map((t) => ["#/requests/swaps", t]);
    try {
      const [acc, req, exp, rev] = await Promise.all([
        db.from("access_requests").select("id").eq("status", "pending"),
        window.IAARequests ? window.IAARequests.counts(sectionCtx()) : Promise.resolve(null),
        window.IAAPasses ? window.IAAPasses.expiringCount(sectionCtx()) : Promise.resolve(0),
        db.from("access_reviews").select("reviewed_at").order("reviewed_at", { ascending: false }).limit(1)
      ]);
      const nAcc = (acc.data || []).length;
      if (nAcc) items.push(["#/people", `${nAcc} access ${nAcc === 1 ? "request" : "requests"} to approve`]);
      if (req && req.leave) items.push(["#/requests/leave", `${req.leave} leave ${req.leave === 1 ? "request" : "requests"} waiting`]);
      if (req && req.urgent) items.push(["#/requests/service", `${req.urgent} urgent or vehicle defect ${req.urgent === 1 ? "request" : "requests"} open`]);
      else if (req && req.service) items.push(["#/requests/service", `${req.service} open stock, equipment or defect ${req.service === 1 ? "request" : "requests"}`]);
      if (exp) items.push(["#/passes", `${exp} ${exp === 1 ? "pass or certificate" : "passes or certificates"} expired or expiring within 30 days`]);
      if (window.IAAManagement) {
        const late = await window.IAAManagement.overdueCount(db);
        if (late) items.push(["#/management", `${late} management ${late === 1 ? "action is" : "actions are"} overdue`]);
      }
      if (window.IAAManagement && window.IAAManagement.riskAttention) {
        (await window.IAAManagement.riskAttention(db)).forEach((t) => items.push(["#/management", t]));
      }
      if (window.IAAFleet) {
        (await window.IAAFleet.attention(db)).forEach((t) => items.push(["#/management", t]));
      }
      if (window.IAAContracts) {
        (await window.IAAContracts.attention(db)).forEach((t) => items.push(["#/management", t]));
      }
      if (window.IAAClock) {
        (await window.IAAClock.attention(db)).forEach((t) => items.push(["#/hours/team", t]));
      }
      if (window.IAAManuals && window.IAAManuals.attention) {
        (await window.IAAManuals.attention(sectionCtx()).catch(() => [])).forEach((t) => items.push(["#/manuals", t]));
      }
      if (window.IAATraining && window.IAATraining.attention) {
        (await window.IAATraining.attention(sectionCtx()).catch(() => [])).forEach((t) => items.push(["#/training/records", t]));
      }
      if (rev && !rev.error) {
        const last = (rev.data || [])[0];
        if (!last || Date.now() - new Date(last.reviewed_at).getTime() > 90 * 86400000) {
          items.push(["#/people", last ? "Quarterly access review is due" : "Record the first quarterly access review"]);
        }
      }
    } catch (e) {
      return null;
    }
    if (!items.length) return null;
    return h("section", { class: "panel panel-attention", "aria-labelledby": "attn-h" },
      h("h2", { id: "attn-h" }, "Needs attention"),
      h("ul", { class: "attention-list" }, items.map((i) => attnItem(i[0], i[1]))));
  }

  // ---------- Briefings (briefings.js) ----------

  async function renderBriefings(main) {
    if (!window.IAABriefings || !window.IAABriefingConvert) {
      fill(main, pageHead("Briefings"), h("p", { class: "notice" }, "The briefing files didn’t load. Reload the page."));
      return;
    }
    return window.IAABriefings.render(main, sectionCtx());
  }

  // ---------- Training (training.js) ----------

  async function renderTraining(main) {
    if (!window.IAATraining || !window.TRAINING) {
      fill(main, pageHead("Training"), h("p", { class: "notice" }, "The training files didn’t load. Reload the page."));
      return;
    }
    return window.IAATraining.render(main, {
      db: db,
      state: state,
      h: h,
      fill: fill,
      pageHead: pageHead,
      setStatus: setStatus,
      logEvent: logEvent
    });
  }

  // ---------- Reports (reports.js) ----------

  async function renderReports(main) {
    if (!window.IAAReports) {
      fill(main, pageHead("Reports"), h("p", { class: "notice" }, "The reports files didn’t load. Reload the page."));
      return;
    }
    return window.IAAReports.render(main, {
      db: db,
      state: state,
      h: h,
      fill: fill,
      pageHead: pageHead,
      setStatus: setStatus,
      logEvent: logEvent
    });
  }

  // ---------- People (management) ----------

  // Quarterly access review (Security Programme 4.2; Data Protection Policy 9.5).
  const ACCESS_REVIEW_DAYS = 90;

  async function renderAccessReviewPanel(people) {
    const res = await db.from("access_reviews").select("*").order("reviewed_at", { ascending: false }).limit(8);
    if (res.error) return null;   // database update 18 not run yet
    const reviews = res.data || [];
    const last = reviews[0];
    const due = last ? new Date(new Date(last.reviewed_at).getTime() + ACCESS_REVIEW_DAYS * 86400000) : null;
    const overdue = !last || due.getTime() < Date.now();
    const active = people.filter((p) => p.active);
    const note = h("textarea", { id: "ar-notes", rows: "2", placeholder: "Optional, e.g. removed access for a leaver, checked airport passes" });
    const status = h("p", { class: "status", role: "status" });
    const save = h("button", {
      class: "btn", type: "button",
      onclick: async function () {
        if (!confirm(`Confirm you have checked all ${active.length} people with access, and that everyone still needs it?`)) return;
        save.disabled = true;
        const snapshot = active.map((p) => ({ email: p.email, name: p.full_name || null, role: p.role, stations: p.station_codes || [] }));
        const { error } = await db.from("access_reviews").insert({ active_accounts: snapshot, notes: note.value.trim() || null });
        save.disabled = false;
        if (error) { setStatus(status, error.message, true); return; }
        await logEvent("access_review_recorded", { accounts: snapshot.length });
        render();
      }
    }, "Record review");
    const fmtDay = (v) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    return h("section", { class: "panel" + (overdue ? " panel-attention" : ""), "aria-labelledby": "ar-h" },
      h("h2", { id: "ar-h" }, "Quarterly access review"),
      h("p", null, last
        ? `Last reviewed ${fmtDay(last.reviewed_at)} by ${last.reviewer_name || "management"}. ${overdue ? "The next review is due now." : "Next review due by " + fmtDay(due) + "."}`
        : "No review recorded yet."),
      h("p", { class: "fineprint" }, "Every three months, check that everyone listed under Staff with access still needs it, untick anyone who has left, and check their airport pass has been returned. This is the access review promised in the Security Programme and the Data Protection Policy."),
      h("div", { class: "field field-wide" }, h("label", { for: "ar-notes" }, "Notes"), note),
      h("div", { class: "row" }, save),
      status,
      reviews.length
        ? h("details", null, h("summary", null, `Previous reviews (${reviews.length})`),
            h("ul", { class: "plain-list" }, reviews.map((r) => h("li", null,
              `${fmtDay(r.reviewed_at)} · ${r.reviewer_name || "management"} · ${(r.active_accounts || []).length} people with access`,
              r.notes ? h("span", { class: "sub" }, r.notes) : null))))
        : null);
  }

  async function renderPeople(main) {
    fill(main, pageHead("People", "Give staff access and set their role and station."), h("p", { class: "empty" }, "Loading staff…"));

    const [peopleRes, invitesRes, requestsRes, ktRes] = await Promise.all([
      db.from("profiles").select("*").order("full_name", { nullsFirst: false }).order("email"),
      db.from("invitations").select("*").is("accepted_at", null).order("created_at", { ascending: false }),
      db.from("access_requests").select("*").eq("status", "pending").order("created_at"),
      db.rpc("kennitala_status")
    ]);
    const requests = requestsRes.error ? [] : (requestsRes.data || []);
    // Kennitala for the time clock iPad (database update 45). Only the last four digits come back.
    const hasKennitala = !ktRes.error;
    const ktSet = {};
    (hasKennitala ? ktRes.data || [] : []).forEach((k) => { ktSet[k.profile_id] = k; });
    if (peopleRes.error) throw peopleRes.error;
    if (invitesRes.error) throw invitesRes.error;
    const data = peopleRes.data || [];
    const invites = invitesRes.data || [];

    const status = h("p", { class: "status", role: "status" });

    const rows = data.map(function (person) {
      const isMe = person.id === state.profile.id;
      const label = person.full_name || person.email;

      const role = h(
        "select",
        { "aria-label": "Role for " + label },
        ALL_ROLES.map((r) => h("option", { value: r, selected: r === person.role }, ROLE_LABELS[r]))
      );

      const station = stationPicker(person.station_codes || [], "Stations for " + label);

      const active = h("input", { type: "checkbox", checked: person.active, disabled: isMe, "aria-label": "Access for " + label });

      // Name and job title: shown on certificates, training records and reports,
      // and the first name is what the roster on Home looks for.
      const nameBox = h("input", { type: "text", value: person.full_name || "", placeholder: "Full name", autocomplete: "off", "aria-label": "Name for " + person.email });
      const titleBox = h("input", { type: "text", value: person.job_title || "", placeholder: "Job title (optional)", autocomplete: "off", "aria-label": "Job title for " + person.email });
      // Only shown once database update 15 (roster names) has been run.
      const hasRosterNames = Object.prototype.hasOwnProperty.call(person, "roster_names");
      const rosterBox = hasRosterNames
        ? h("input", { type: "text", value: person.roster_names || "", placeholder: "Name on the roster, e.g. Beggi", autocomplete: "off", "aria-label": "Roster name for " + person.email, title: "How this person appears on the roster. Separate several with commas, e.g. Josh, Joshy" })
        : null;
      // Only shown once database update 27 has been run. One person at a time.
      const hasSafetyFlag = Object.prototype.hasOwnProperty.call(person, "safety_manager");
      const safetyBox = hasSafetyFlag ? h("input", { type: "checkbox", checked: !!person.safety_manager }) : null;
      const safetyLabel = hasSafetyFlag
        ? h("label", { class: "choice choice-inline", title: "Receives the reporter’s name on confidential reports. Must have the Management role." },
            safetyBox, h("span", null, "Safety & Security Manager"))
        : null;
      // Only shown once database update 41 has been run. Any number of people.
      const hasMaintFlag = Object.prototype.hasOwnProperty.call(person, "maintenance_manager");
      const maintBox = hasMaintFlag ? h("input", { type: "checkbox", checked: !!person.maintenance_manager }) : null;
      const maintLabel = hasMaintFlag
        ? h("label", { class: "choice choice-inline", title: "Manages the GSE and vehicle register, equipment and defect requests at every station, without the rest of Management." },
            maintBox, h("span", null, "Maintenance Manager"))
        : null;

      // Only shown once database update 59 has been run. Any number of people.
      const hasTrainerFlag = Object.prototype.hasOwnProperty.call(person, "ramp_trainer");
      const trainerBox = hasTrainerFlag ? h("input", { type: "checkbox", checked: !!person.ramp_trainer }) : null;
      const trainerLabel = hasTrainerFlag
        ? h("label", { class: "choice choice-inline", title: "Records practical assessments for others, for the tasks they are signed off on themselves (Training Manual GH-TRN-001 §5)." },
            trainerBox, h("span", null, "Ramp trainer"))
        : null;

      // Kennitala for the time clock iPad: typed here, never shown again (only the last four digits).
      const ktBox = hasKennitala
        ? h("input", { type: "text", inputmode: "numeric", autocomplete: "off", maxlength: "11", placeholder: ktSet[person.id] ? "New kennitala (to change it)" : "Kennitala (time clock iPad)", "aria-label": "Kennitala for " + label })
        : null;
      const ktNote = hasKennitala ? h("span", { class: "sub kt-note" }) : null;
      const showKt = function () {
        if (!ktNote) return;
        ktNote.replaceChildren();
        const k = ktSet[person.id];
        if (!k) { ktNote.append("No kennitala – can’t use the time clock iPad"); return; }
        const remove = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Remove");
        remove.addEventListener("click", async function () {
          if (!confirm(`Remove ${label}’s kennitala? They won’t be able to use the time clock iPad.`)) return;
          const r = await db.rpc("set_kennitala", { p_profile: person.id, p_kennitala: "" });
          if (r.error) { setStatus(status, r.error.message, true); return; }
          delete ktSet[person.id];
          await logEvent("kennitala_removed", { profile_id: person.id, email: person.email });
          showKt();
          setStatus(status, `Removed the kennitala for ${label}.`, false, true);
        });
        ktNote.append(`Kennitala set (…${k.last_four}) `, remove);
      };
      showKt();

      const save = h(
        "button",
        {
          class: "btn btn-small",
          type: "button",
          onclick: async function () {
            if (isMe && role.value !== "management" && !confirm("You’re removing your own management access. Continue?")) {
              return;
            }
            // The kennitala first, so a typo stops the save before anything else changes.
            if (ktBox && ktBox.value.trim()) {
              save.disabled = true;
              const kr = await db.rpc("set_kennitala", { p_profile: person.id, p_kennitala: ktBox.value.trim() });
              save.disabled = false;
              if (kr.error) { setStatus(status, `${label}: ${kr.error.message}`, true); return; }
              ktSet[person.id] = { profile_id: person.id, last_four: kr.data };
              ktBox.value = "";
              ktBox.placeholder = "New kennitala (to change it)";
              await logEvent("kennitala_set", { profile_id: person.id, email: person.email });
              showKt();
            }
            const changes = {
              role: role.value,
              station_codes: station.values(),
              active: active.checked,
              full_name: nameBox.value.trim().replace(/\s+/g, " ") || null,
              job_title: titleBox.value.trim() || null
            };
            if (rosterBox) changes.roster_names = rosterBox.value.split(",").map((x) => x.trim()).filter(Boolean).join(", ") || null;
            if (maintBox) changes.maintenance_manager = maintBox.checked;
            if (trainerBox) changes.ramp_trainer = trainerBox.checked;
            if (safetyBox) {
              changes.safety_manager = safetyBox.checked;
              if (changes.safety_manager && changes.role !== "management") {
                setStatus(status, "The Safety & Security Manager must have the Management role.", true);
                return;
              }
            }
            save.disabled = true;
            const safetyChanged = !!safetyBox && !!changes.safety_manager !== !!person.safety_manager;
            // Moving the Safety & Security Manager role: clear it from the previous holder first.
            if (safetyBox && changes.safety_manager && !person.safety_manager) {
              const clear = await db.from("profiles").update({ safety_manager: false }).eq("safety_manager", true).neq("id", person.id);
              if (clear.error) { save.disabled = false; setStatus(status, clear.error.message, true); return; }
            }
            const { error: upErr } = await db.from("profiles").update(changes).eq("id", person.id);
            save.disabled = false;
            if (upErr) {
              setStatus(status, upErr.message, true);
              return;
            }
            await logEvent("profile_updated", {
              profile_id: person.id,
              email: person.email,
              before: { role: person.role, station_codes: person.station_codes, active: person.active, full_name: person.full_name, job_title: person.job_title, roster_names: person.roster_names, safety_manager: person.safety_manager },
              after: changes
            });
            Object.assign(person, changes);
            nameBox.value = changes.full_name || "";
            titleBox.value = changes.job_title || "";
            if (rosterBox) rosterBox.value = changes.roster_names || "";
            setStatus(status, `Saved changes for ${changes.full_name || person.email}.`, false, true);
            if (isMe || safetyChanged) loadAndRender();
          }
        },
        "Save"
      );

      return h(
        "tr",
        null,
        h("td", { class: "person-edit" }, nameBox, titleBox, rosterBox, ktBox, ktNote, safetyLabel, maintLabel, trainerLabel, h("span", { class: "sub" }, person.email)),
        h("td", null, role),
        h("td", null, station.node),
        h("td", null, active),
        h("td", null, save,
          person.active ? h("a", { class: "btn btn-quiet btn-small", href: "#/hours/team/person/" + person.id, title: "Open their hours" }, "Hours ›") : null,
          window.IAAReminders && person.active && person.id !== state.profile.id ? window.IAAReminders.button(sectionCtx(), person) : null)
      );
    });

    const inviteBtn = h("button", { class: "btn", type: "button", onclick: function () {
      const panel = document.getElementById("invite-h");
      if (!panel) return;
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
      const first = panel.parentNode.querySelector("input[type=email], input");
      if (first) setTimeout(() => first.focus({ preventScroll: true }), 350);
    } }, "Invite someone");
    fill(
      main,
      h("div", { class: "page-head page-head-row" },
        h("div", null, h("h1", null, "People"), h("p", null, "Who can sign in, their role and stations.")),
        h("div", { class: "row row-tight" }, inviteBtn)),
      requests.length ? renderRequestsPanel(requests) : null,
      h(
        "section",
        { class: "panel panel-table", "aria-labelledby": "staff-h" },
        h("h2", { id: "staff-h" }, "Staff with access"),
        rows.length
          ? h(
              "div",
              { class: "table-wrap" },
              h(
                "table",
                null,
                h("thead", null, h("tr", null, h("th", null, "Name, job title and roster name"), h("th", null, "Role"), h("th", null, "Stations"), h("th", null, "Access"), h("th", null, ""))),
                h("tbody", null, rows)
              )
            )
          : h("p", { class: "empty" }, "No one has signed in yet. Use Invite someone, then share the portal address with them."),
        status
      ),
      renderInvitePanel(data, invites),
      await renderAccessReviewPanel(data)
    );
  }

  function renderRequestsPanel(requests) {
    const status = h("p", { class: "status", role: "status" });
    const rows = requests.map(function (r) {
      const role = h("select", { "aria-label": "Role for " + r.full_name }, ALL_ROLES.map((x) => h("option", { value: x, selected: x === "staff" }, ROLE_LABELS[x])));
      const stations = stationPicker(r.station_codes || [], "Stations for " + r.full_name, true);
      const approve = h("button", {
        class: "btn btn-small",
        type: "button",
        onclick: async function () {
          approve.disabled = true;
          const { error } = await db.rpc("approve_access_request", { p_id: r.id, p_role: role.value, p_stations: stations.values() });
          if (error) { approve.disabled = false; setStatus(status, error.message, true); return; }
          try {
            await fetch("/api/access-notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id }) });
          } catch (err) {
            // the 10-minute check sends the approval email
          }
          render();
        }
      }, "Approve");
      const decline = h("button", {
        class: "btn btn-quiet btn-small",
        type: "button",
        onclick: async function () {
          if (!confirm(`Decline the request from ${r.full_name} (${r.email})?`)) return;
          decline.disabled = true;
          const { error } = await db.rpc("decline_access_request", { p_id: r.id });
          if (error) { decline.disabled = false; setStatus(status, error.message, true); return; }
          render();
        }
      }, "Decline");
      return h(
        "tr",
        null,
        h("td", null, r.full_name, h("span", { class: "sub" }, r.email),
          r.job ? h("span", { class: "sub" }, r.job) : null,
          r.message ? h("span", { class: "sub request-message" }, "“" + r.message + "”") : null,
          h("span", { class: "sub" }, "Asked " + new Date(r.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))),
        h("td", null, role),
        h("td", null, stations.node),
        h("td", null, h("div", { class: "row row-tight" }, approve, decline))
      );
    });

    return h(
      "section",
      { class: "panel panel-attention", "aria-labelledby": "requests-h" },
      h("h2", { id: "requests-h" }, `Access requests: ${requests.length}`),
      h("p", null, "These people signed in with a verified email address and asked for access. Only approve people you know work for Iceland Aero Agents. They’re emailed when you approve them."),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          null,
          h("thead", null, h("tr", null, h("th", null, "Person"), h("th", null, "Role"), h("th", null, "Stations"), h("th", null, ""))),
          h("tbody", null, rows)
        )
      ),
      status
    );
  }

  let inviteNotice = null;   // one-off message shown after inviting or resending

  function sendInvite(address) {
    return fetch("/api/staff-notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "invite", email: address })
    })
      .then((r) => r.json())
      .then((j) => ((j.results || [])[0] || {}).status === "sent")
      .catch(() => false);
  }

  function inviteTime(v) {
    return new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  function renderInvitePanel(people, invites) {
    const email = h("input", { id: "invite-email", type: "email", required: true, autocomplete: "off", placeholder: "name@gmail.com" });
    const name = h("input", { id: "invite-name", type: "text", autocomplete: "off", placeholder: "Full name" });
    const role = h(
      "select",
      { id: "invite-role" },
      ALL_ROLES.map((r) => h("option", { value: r, selected: r === "staff" }, ROLE_LABELS[r]))
    );
    const station = stationPicker([], "Stations for the new person", true);
    const addBtn = h("button", { class: "btn", type: "submit" }, "Invite");
    const status = h("p", { class: "status", role: "status" });

    const pending = invites.map(function (inv) {
      const resend = h(
        "button",
        {
          class: "btn btn-quiet btn-small",
          type: "button",
          onclick: async function () {
            resend.disabled = true;
            const { error } = await db.from("invitations")
              .update({ invite_sent_at: null, invite_error: null, invite_attempts: 0, invite_claimed_at: null })
              .eq("email", inv.email);
            if (error) { resend.disabled = false; setStatus(status, error.message, true); return; }
            const ok = await sendInvite(inv.email);
            await logEvent("invitation_resent", { email: inv.email });
            inviteNotice = ok
              ? { text: `Invitation emailed again to ${inv.email}.` }
              : { text: `The invitation to ${inv.email} couldn’t be sent just now. It will be retried within 10 minutes.`, isError: true };
            render();
          }
        },
        inv.invite_sent_at ? "Resend invite" : "Send invite"
      );
      const emailState = inv.invite_sent_at
        ? h("span", { class: "sub" }, "Emailed " + inviteTime(inv.invite_sent_at))
        : inv.invite_error
          ? h("span", { class: "sub is-error" }, "Not sent: " + inv.invite_error)
          : h("span", { class: "sub" }, "Sending…");
      const cancel = h(
        "button",
        {
          class: "btn btn-quiet btn-small",
          type: "button",
          onclick: async function () {
            if (!confirm(`Cancel the invitation for ${inv.email}?`)) return;
            cancel.disabled = true;
            const { error } = await db.from("invitations").delete().eq("email", inv.email);
            cancel.disabled = false;
            if (error) {
              setStatus(status, error.message, true);
              return;
            }
            await logEvent("invitation_cancelled", { email: inv.email });
            render();
          }
        },
        "Cancel invitation"
      );
      return h(
        "tr",
        null,
        h("td", null, inv.full_name || "No name given", h("span", { class: "sub" }, inv.email)),
        h("td", null, ROLE_LABELS[inv.role]),
        h("td", null, (inv.station_codes || []).join(", ") || "None"),
        h("td", null, emailState),
        h("td", null, h("div", { class: "row row-tight" }, resend, cancel))
      );
    });

    return h(
      "section",
      { class: "panel", "aria-labelledby": "invite-h" },
      h("h2", { id: "invite-h" }, "Invite staff"),
      h(
        "p",
        null,
        "Add the email address the person will sign in with. Personal addresses are fine. They are emailed an invitation with the portal link and how to sign in. Anyone with an @iaa.is address can also sign in without an invitation, as Staff with no station."
      ),
      h(
        "form",
        {
          class: "row",
          onsubmit: async function (e) {
            e.preventDefault();
            const address = email.value.trim().toLowerCase();
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) {
              setStatus(status, "Enter a full email address, for example name@gmail.com.", true);
              return;
            }
            if (people.some((p) => p.email === address)) {
              setStatus(status, `${address} already has access. Change their role or station in the list below.`, true);
              return;
            }
            const invite = {
              email: address,
              full_name: name.value.trim() || null,
              role: role.value,
              station_codes: station.values()
            };
            addBtn.disabled = true;
            const { error } = await db.from("invitations").insert(invite);
            addBtn.disabled = false;
            if (error) {
              setStatus(status, error.code === "23505" ? `${address} has already been invited.` : error.message, true);
              return;
            }
            await logEvent("invitation_created", invite);
            const ok = await sendInvite(address);
            inviteNotice = ok
              ? { text: `Invitation emailed to ${address}.` }
              : { text: `${address} has been invited, but the email couldn’t be sent just now. It will be retried within 10 minutes.`, isError: true };
            render();
          }
        },
        h("div", { class: "field" }, h("label", { for: "invite-email" }, "Email"), email),
        h("div", { class: "field" }, h("label", { for: "invite-name" }, "Name"), name),
        h("div", { class: "field" }, h("label", { for: "invite-role" }, "Role"), role),
        h("div", { class: "field" }, h("span", { class: "field-label" }, "Stations"), station.node),
        addBtn
      ),
      status,
      (function () {
        if (!inviteNotice) return null;
        const n = h("p", { class: inviteNotice.isError ? "notice is-error" : "notice" }, inviteNotice.text);
        inviteNotice = null;
        return n;
      })(),
      pending.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              null,
              h("caption", { class: "caption" }, "Waiting to sign in"),
              h("thead", null, h("tr", null, h("th", null, "Name"), h("th", null, "Role"), h("th", null, "Stations"), h("th", null, "Invitation email"), h("th", null, ""))),
              h("tbody", null, pending)
            )
          )
        : null
    );
  }

  // ---------- Stations (management) ----------

  async function renderBackups(main) {
    if (!window.IAABackups) return sectionMissing(main, "Backups");
    return window.IAABackups.render(main, sectionCtx());
  }

  async function renderStations(main) {
    const status = h("p", { class: "status", role: "status" });

    const rows = state.stations.map(function (s) {
      const name = h("input", { type: "text", value: s.name, "aria-label": "Name for " + s.code });
      const order = h("input", { type: "number", value: String(s.sort_order), "aria-label": "Order for " + s.code, min: "0", step: "10" });
      const active = h("input", { type: "checkbox", checked: s.active, "aria-label": s.code + " active" });
      const save = h(
        "button",
        {
          class: "btn btn-small",
          type: "button",
          onclick: async function () {
            const changes = { name: name.value.trim() || s.name, sort_order: parseInt(order.value, 10) || 0, active: active.checked };
            save.disabled = true;
            const { error } = await db.from("stations").update(changes).eq("code", s.code);
            save.disabled = false;
            if (error) {
              setStatus(status, error.message, true);
              return;
            }
            await logEvent("station_updated", { code: s.code, before: { name: s.name, sort_order: s.sort_order, active: s.active }, after: changes });
            Object.assign(s, changes);
            render();
          }
        },
        "Save"
      );
      return h("tr", null, h("td", { class: "code" }, s.code), h("td", null, name), h("td", null, order), h("td", null, active), h("td", null, save));
    });

    const newCode = h("input", { id: "new-code", type: "text", maxlength: "4", placeholder: "BIEG", autocomplete: "off" });
    const newName = h("input", { id: "new-name", type: "text", placeholder: "Egilsstaðir" });
    const addStatus = h("p", { class: "status", role: "status" });
    const addBtn = h("button", { class: "btn", type: "submit" }, "Add station");

    fill(
      main,
      pageHead("Stations", "Add stations and choose which ones are active."),
      h(
        "section",
        { class: "panel" },
        h(
          "div",
          { class: "table-wrap" },
          h(
            "table",
            null,
            h("thead", null, h("tr", null, h("th", null, "Code"), h("th", null, "Name"), h("th", null, "Order"), h("th", null, "Active"), h("th", null, ""))),
            h("tbody", null, rows)
          )
        ),
        status
      ),
      h(
        "section",
        { class: "panel", "aria-labelledby": "add-h" },
        h("h2", { id: "add-h" }, "Add a station"),
        h(
          "form",
          {
            class: "row",
            onsubmit: async function (e) {
              e.preventDefault();
              const code = newCode.value.trim().toUpperCase();
              const name = newName.value.trim();
              if (!/^[A-Z]{4}$/.test(code)) {
                setStatus(addStatus, "Enter the four-letter ICAO code, for example BIEG.", true);
                return;
              }
              if (!name) {
                setStatus(addStatus, "Enter the station name.", true);
                return;
              }
              addBtn.disabled = true;
              const sortOrder = state.stations.reduce((max, s) => Math.max(max, s.sort_order), 0) + 10;
              const { data, error } = await db.from("stations").insert({ code: code, name: name, sort_order: sortOrder }).select().single();
              addBtn.disabled = false;
              if (error) {
                setStatus(addStatus, error.code === "23505" ? `${code} already exists.` : error.message, true);
                return;
              }
              await logEvent("station_added", { code: code, name: name });
              state.stations.push(data);
              render();
            }
          },
          h("div", { class: "field" }, h("label", { for: "new-code" }, "ICAO code"), newCode),
          h("div", { class: "field" }, h("label", { for: "new-name" }, "Name"), newName),
          addBtn
        ),
        addStatus
      )
    );
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  // Builds DOM elements safely: text is never interpreted as HTML.
  function h(tag, props) {
    const node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        const value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === "class") node.className = value;
        else if (key.indexOf("on") === 0 && typeof value === "function") node.addEventListener(key.slice(2), value);
        else if (key === "value") node.value = value;
        else if (key === "checked") node.checked = !!value;
        else if (key === "selected") { node.setAttribute("selected", ""); node.selected = true; }
        else if (key === "style") setStyle(node, value);
        else node.setAttribute(key, value === true ? "" : value);
      });
    }
    appendChildren(node, Array.prototype.slice.call(arguments, 2));
    return node;
  }

  // Styles are set through the browser's style API, never as a style="" attribute:
  // the site's Content-Security-Policy (style-src 'self') blocks inline style
  // attributes, but allows styles set from script this way.
  function setStyle(node, value) {
    if (value && typeof value === "object") { Object.keys(value).forEach((k) => { node.style[k] = value[k]; }); return; }
    String(value).split(";").forEach(function (decl) {
      const i = decl.indexOf(":");
      if (i < 1) return;
      const prop = decl.slice(0, i).trim(), raw = decl.slice(i + 1).trim();
      const important = /!important\s*$/i.test(raw);
      node.style.setProperty(prop, raw.replace(/\s*!important\s*$/i, ""), important ? "important" : "");
    });
  }

  // A person's name: for management, a link to their hours profile (Hours -> Team -> person).
  // Everyone else sees the plain name. Used wherever the portal shows someone's name.
  window.IAAPersonLink = function (hh, id, name) {
    const label = name || "Former staff";
    if (!id || !state.profile || state.profile.role !== "management") return label;
    return (hh || h)("a", { class: "person-link", href: "#/hours/team/person/" + id, title: "Open " + label + "’s hours" }, label);
  };

  function appendChildren(node, children) {
    children.forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) appendChildren(node, child);
      else node.append(child instanceof Node ? child : String(child));
    });
  }

  // A row of tick boxes, one per station. Inactive stations only show
  // when the person already has them (or when hideInactive is false).
  function stationPicker(selected, label, hideInactive) {
    const boxes = [];
    const group = h(
      "div",
      { class: "station-picks", role: "group", "aria-label": label },
      state.stations
        .filter((s) => s.active || (!hideInactive && selected.indexOf(s.code) !== -1))
        .map(function (s) {
          const box = h("input", { type: "checkbox", value: s.code, checked: selected.indexOf(s.code) !== -1 });
          boxes.push(box);
          return h("label", { class: "station-pick", title: s.name }, box, h("span", null, s.active ? s.code : s.code + " (inactive)"));
        })
    );
    return {
      node: group,
      values: function () { return boxes.filter((b) => b.checked).map((b) => b.value); }
    };
  }

  // Replaces a container's content, skipping empty (null) entries.
  function fill(node) {
    node.replaceChildren();
    appendChildren(node, Array.prototype.slice.call(arguments, 1));
    // Tables that turn into cards on phones: each cell gets its column name.
    node.querySelectorAll("table.cards-on-phone").forEach((t) => {
      const heads = Array.from(t.querySelectorAll("thead th")).map((th) => th.textContent.trim());
      t.querySelectorAll("tbody tr").forEach((tr) => Array.from(tr.children).forEach((td, i) => { if (heads[i]) td.setAttribute("data-label", heads[i]); }));
    });
    // A combined menu entry's tabs stay at the top of its pages.
    if (sectionTabs && node === sectionTabs.main) node.prepend(sectionTabs.el);
  }

  function pageHead(title, intro) {
    return h("div", { class: "page-head" }, h("h1", null, title), intro ? h("p", null, intro) : null);
  }

  function messageScreen(title, text) {
    const extras = Array.prototype.slice.call(arguments, 2);
    return h(
      "div",
      { class: "signin" },
      h("img", { class: "signin-logo", src: "logo.svg", alt: cfg.companyName || "Iceland Aero Agents", width: "260", height: "85" }),
      h(
        "div",
        { class: "signin-card" },
        h("div", { class: "signin-head" }, h("h1", null, title)),
        h("p", null, text),
        extras
      )
    );
  }

  function signOutButton(label) {
    return h(
      "button",
      {
        class: "btn btn-quiet btn-small",
        type: "button",
        onclick: async function () {
          try {
            await db.auth.signOut();
          } catch (err) {
            console.warn("Sign-out failed:", err);
          }
          state.user = null;
          state.profile = null;
          state.signin = { step: "email", email: "" };
          history.replaceState(null, "", location.pathname + "#/home");
          render();
        }
      },
      label || "Sign out"
    );
  }

  function setStatus(node, text, isError, isOk) {
    node.textContent = text;
    node.className = "status" + (isError ? " is-error" : "") + (isOk ? " is-ok" : "");
  }

  async function logEvent(action, details) {
    // actor_id is filled in by the database from the sign-in token.
    const { error } = await db.from("audit_log").insert({ action: action, details: details || {} });
    if (error) console.warn("Audit log entry failed:", error.message);
  }

  function sessionUser(res) {
    const data = res && res.data;
    if (!data) return null;
    if (data.user) return data.user;
    if (data.session && data.session.user) return data.session.user;
    return null;
  }

  function currentRoute() {
    const match = location.hash.match(/^#\/([a-z-]+)/);
    return match ? match[1] : "home";
  }

  function redirectUrl() {
    return location.origin + location.pathname;
  }

  // Google sign-in sends people back with ?error=... if something failed.
  function readReturnErrorFromUrl() {
    const params = new URLSearchParams(location.search);
    const err = params.get("error");
    if (!err) return;
    state.message = { text: "Sign-in didn’t complete (" + err.replace(/_/g, " ") + "). Try again.", isError: true };
    history.replaceState(null, "", location.pathname + location.hash);
  }

  function friendlyAuthError(error) {
    const code = (error && (error.code || error.status)) || "";
    const message = (error && error.message) || "";
    if (/TOO_MANY_ATTEMPTS/i.test(code) || /too many/i.test(message)) {
      return "Too many attempts. Request a new code and try again.";
    }
    if (/INVALID_OTP|OTP_EXPIRED/i.test(code) || /invalid otp|expired/i.test(message)) {
      return "That code is wrong or has expired. Check the newest email, or request a new code.";
    }
    if (/INVALID_EMAIL_OR_PASSWORD/i.test(code) || /invalid email or password/i.test(message)) {
      return "That email and password don’t match. Check them, or use “Forgot your password?” to set a new one.";
    }
    if (/PASSWORD_TOO_SHORT/i.test(code) || /password.*short/i.test(message)) return "Use at least 8 characters for your password.";
    if (/PASSWORD_TOO_LONG/i.test(code)) return "That password is too long.";
    if (/not enabled|disabled|EMAIL_PASSWORD/i.test(message + " " + code) && /password|email/i.test(message)) {
      return "Password sign-in isn’t switched on yet. Use “Email me a sign-in code instead” for now.";
    }
    if (code === 429 || /rate limit/i.test(message)) {
      return "Too many sign-in emails were sent. Wait a few minutes and try again.";
    }
    return message || "Something went wrong. Try again.";
  }

  function displayName() {
    return state.profile.full_name || state.profile.email;
  }

  function firstName() {
    if (state.profile.full_name) return state.profile.full_name.split(" ")[0];
    return state.profile.email.split("@")[0];
  }

  // ------------------------------------------------------------------
  // Updates: an open portal keeps running the files it started with, so it
  // checks which version is live (api/version.js) when opened, when someone
  // comes back to it, and every 10 minutes. Coming back after an update, it
  // reloads itself – unless something has been typed into a form, in which
  // case (and whenever it's on screen) it shows an "Update now" bar instead.
  // ------------------------------------------------------------------
  let loadedVersion = null, hiddenAt = 0, updateBar = null;
  async function liveVersion() {
    try { const r = await fetch("/api/version", { cache: "no-store" }); if (!r.ok) return null; return (await r.json()).version || null; }
    catch (e) { return null; }
  }
  function somethingTyped() {
    return Array.from(document.querySelectorAll("main textarea, main input[type=text], main input:not([type]), main input[type=email]"))
      .some((el) => el.value && el.value.trim() && !el.readOnly && el.id !== "riddle-answer");
  }
  function showUpdateBar() {
    if (updateBar) return;
    updateBar = h("div", { class: "update-bar", role: "status" },
      h("span", null, "The portal has been updated."),
      h("button", { class: "btn btn-small", type: "button", onclick: function () { location.reload(); } }, "Update now"));
    document.body.appendChild(updateBar);
  }
  async function checkForUpdate(returning) {
    const v = await liveVersion();
    if (!v) return;
    if (!loadedVersion) { loadedVersion = v; return; }
    if (v === loadedVersion) return;
    if (returning && !somethingTyped()) { location.reload(); return; }
    showUpdateBar();
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    checkForUpdate(hiddenAt && Date.now() - hiddenAt > 20000);
  });
  window.addEventListener("pageshow", function (e) { if (e.persisted) checkForUpdate(true); });   // back from the phone’s app switcher
  setInterval(function () { checkForUpdate(false); }, 10 * 60 * 1000);
  checkForUpdate(false);
})();
