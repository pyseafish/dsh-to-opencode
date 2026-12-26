// opencode browser entry (source: src/client/index.js)
// Injects the stylesheet, registers the en/zh dictionaries and registers the
// main panel, the native-sidebar session bridge and the settings section.
//
// The plugin deliberately does NOT register a `sidebar.panellist` entry: the
// OpenCode surface lives in DSH's own sidebar (see src/client/sidebar-nav.js),
// next to the native workspace/session list, instead of a second "OpenCode"
// row in the upper panel list.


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
      return ocAttachDshSessions(ctx);
    }, OPENCODE_NS + ":dsh-sessions");
  } catch (error) {
    console.warn("[opencode] DSH session bridge unavailable:", error);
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
