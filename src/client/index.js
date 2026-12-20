// opencode browser entry (source: src/client/index.js)
// Injects the stylesheet, registers the en/zh dictionaries and registers the
// main panel, sidebar icon and settings section with DSH.

const OPENCODE_FALLBACK_ICON_PATHS = ["M12 3.6c-4.7 0-8.4 3.2-8.4 7.2 0 2.2 1.1 4.2 2.9 5.5-.2 1.1-.8 2.2-1.7 3 1.7-.2 3.2-.8 4.4-1.7.9.2 1.9.4 2.8.4 4.7 0 8.4-3.2 8.4-7.2S16.7 3.6 12 3.6Z", "M8.2 10.9h.01", "M12 10.9h.01", "M15.8 10.9h.01"];

const inject = ["slots", "locale", "configForms"];

var OPENCODE_APPLY_CTX = null;

function ocSlotLangValue() {
  try {
    if (OPENCODE_APPLY_CTX && OPENCODE_APPLY_CTX.locale && typeof OPENCODE_APPLY_CTX.locale.getLocale === "function") {
      return ocLocaleLang(OPENCODE_APPLY_CTX);
    }
  } catch (error) { /* fall through */ }
  return ocI18nLang();
}

function useOpenCodeSlotLang() {
  var langState = React.useState(function () { return ocSlotLangValue(); });
  var lang = langState[0];
  var setLang = langState[1];
  React.useEffect(function () {
    var off = null;
    try {
      if (OPENCODE_APPLY_CTX && OPENCODE_APPLY_CTX.locale && typeof OPENCODE_APPLY_CTX.locale.subscribe === "function") {
        off = OPENCODE_APPLY_CTX.locale.subscribe(function () { setLang(ocSlotLangValue()); });
      }
    } catch (error) { off = null; }
    setLang(ocSlotLangValue());
    return function () {
      try {
        if (typeof off === "function") off();
        else if (off && typeof off.dispose === "function") off.dispose();
      } catch (error) { /* ignore */ }
    };
  }, []);
  return lang;
}

function SidebarIcon(props) {
  var size = props && props.size ? Number(props.size) : 18;
  if (!isFinite(size) || size <= 0) size = 18;
  var active = !!(props && props.active);
  var paths = OPENCODE_FALLBACK_ICON_PATHS.map(function (d, index) {
    return h("path", { key: "p" + index, d: d });
  });
  return h("svg", {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: active ? 1.9 : 1.7,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    "data-oc-sidebar-icon": "1"
  }, paths);
}

function OpenCodeMainSlot(props) {
  var lang = useOpenCodeSlotLang();
  return h(MainPanel, Object.assign({}, props, { lang: lang }));
}

function OpenCodeSettingsSlot(props) {
  var lang = useOpenCodeSlotLang();
  return h(SettingsSection, Object.assign({}, props, { lang: lang }));
}

function OpenCodeSidebarSlot(props) {
  var lang = useOpenCodeSlotLang();
  return h(OpenCodeSidebarBridge, Object.assign({}, props, { lang: lang }));
}

function apply(ctx) {
  OPENCODE_APPLY_CTX = ctx;

  try {
    ocInjectStyles();
  } catch (error) {
    console.warn("[opencode] style injection failed:", error);
  }

  try {
    ctx.effect(function () {
      return ocAttachDshCwd(ctx);
    }, OPENCODE_NS + ":cwd");
  } catch (error) {
    console.warn("[opencode] workspace directory tracking unavailable:", error);
  }

  try {
    ctx.effect(function () {
      return ctx.locale.register(OPENCODE_NS, OC_I18N_TEXTS);
    }, OPENCODE_NS + ":locale");
  } catch (error) {
    console.warn("[opencode] locale registration failed:", error);
  }

  try {
    ctx.effect(function () {
      return ctx.slots.inject("main", function () {
        return ctx.slots.register({
          name: "main",
          key: "opencode",
          locale: OPENCODE_NS
        }, OpenCodeMainSlot);
      });
    }, OPENCODE_NS + ":main");
  } catch (error) {
    console.warn("[opencode] main panel registration failed:", error);
  }

  try {
    ctx.effect(function () {
      return ctx.slots.inject("sidebar.panellist", function () {
        return ctx.slots.register({
          name: "sidebar.panellist",
          id: "opencode",
          order: 20,
          label: function () { return ctx.locale.bind(OPENCODE_NS)("nav.title"); },
          locale: OPENCODE_NS
        }, SidebarIcon);
      });
    }, OPENCODE_NS + ":sidebar");
  } catch (error) {
    console.warn("[opencode] sidebar icon registration failed:", error);
  }

  try {
    ctx.effect(function () {
      return ctx.slots.inject("sidebar.footer.action", function () {
        return ctx.slots.register({
          name: "sidebar.footer.action",
          id: "opencode-sidebar-source",
          order: 10,
          locale: OPENCODE_NS
        }, OpenCodeSidebarSlot);
      });
    }, OPENCODE_NS + ":sidebar-source");
  } catch (error) {
    console.warn("[opencode] sidebar source registration failed:", error);
  }

  try {
    ctx.effect(function () {
      return ctx.slots.inject("settings.section", function () {
        return ctx.slots.register({
          name: "settings.section",
          id: "opencode",
          order: 90,
          label: function () { return ctx.locale.bind(OPENCODE_NS)("nav.settings"); },
          locale: OPENCODE_NS,
          inject: function () { return {}; }
        }, OpenCodeSettingsSlot);
      });
    }, OPENCODE_NS + ":settings-section");
  } catch (error) {
    console.warn("[opencode] settings section registration failed:", error);
  }
}
