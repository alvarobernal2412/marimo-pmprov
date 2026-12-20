import "./theme.css";
import { segmentedControl } from "./components/segmented-control";
import { renderCurated } from "./views/curated";
import { handleExportResult } from "./export";
import { renderTree } from "./views/tree";
import { armPicker } from "./picker";
import { armGutterAffordance } from "./gutter";
import { icon } from "./components/icons";
import { sendAgainWhenBackOnline } from "./reconnect";
import { armSidebarResize } from "./sidebar-resize";
import { armChartCapture } from "./chart-capture";
import { armChartRestore } from "./chart-restore";
import { armHostTags } from "./host-tags";
import { refreshBadges } from "./components/artifact-badge";
import { armLiveRestore } from "./live-restore";
import { armChatDrawer } from "./chat-drawer";
import { armTableControl } from "./table-control";

interface AnyModel {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  save_changes(): void;
  on(event: string, callback: () => void): void;
}

function render({ model, el }: { model: AnyModel; el: HTMLElement }): void {
  sendAgainWhenBackOnline(model);
  (el as HTMLElement & { _pwTreePortal?: HTMLElement })._pwTreePortal?.remove();
  el.innerHTML = "";
  const root = document.createElement("div");
  root.className = "pw-root";
  el.appendChild(root);

  const content = document.createElement("div");
  content.className = "pw-content";
  root.appendChild(content);

  const tabs = document.createElement("div");
  content.appendChild(tabs);


  const body = document.createElement("div");
  body.className = "pw-body";
  content.appendChild(body);

  // marimo's sidebar collapse just shrinks the host width — it doesn't
  // unmount our content — so watch our own width and hide ourselves once
  // there's no usable space, instead of leaving clipped text visible.
  const COLLAPSE_WIDTH_PX = 80;
  const collapseObserver = new ResizeObserver((entries) => {
    const width = entries[0]?.contentRect.width ?? root.clientWidth;
    root.classList.toggle("pw-collapsed", width < COLLAPSE_WIDTH_PX);
    // Collapsing/expanding the sidebar changes root's own width but fires no
    // window "resize" event, so the tree portal's left offset (anchored to
    // root's right edge) would otherwise go stale and leave a dead gap.
    if (treePortal.style.display !== "none") positionTreePortal();
  });
  collapseObserver.observe(root);
  // the panel may not be on the page yet when it is first drawn, so look for the sidebar around it a few times
  [0, 300, 1500].forEach((delay) => setTimeout(() => root.isConnected && armSidebarResize(root), delay));

  const pickBtn = document.createElement("button");
  pickBtn.className = "pw-pick-btn";
  let armed = false;
  function setPickLabel(text: string): void {
    pickBtn.textContent = "";
    pickBtn.appendChild(icon("crosshair"));
    pickBtn.appendChild(document.createTextNode(text));
  }
  setPickLabel("Anchor");
  pickBtn.title = "Anchor the annotation to an output of the notebook";
  function resetPickBtn(): void {
    armed = false;
    pickBtn.classList.remove("pw-pick-btn-armed");
    setPickLabel("Anchor");
    document.body.classList.remove("pw-picking-active");
  }
  pickBtn.addEventListener("click", () => {
    if (armed) return;
    armed = true;
    pickBtn.classList.add("pw-pick-btn-armed");
    setPickLabel("Esc to cancel");
    document.body.classList.add("pw-picking-active");
    armPicker(
      model,
      (selection) => {
        resetPickBtn();
        const current = (model.get("selection") as Record<string, unknown>) ?? {};
        model.set("selection", { ...current, artifact: selection });
        model.save_changes();
        renderBody();
      },
      () => {
        resetPickBtn();
      },
      // the picture of a host-named anchor comes after the pick: it goes into the selection if that pick is still the one selected
      (picked, snapshot) => {
        const current = (model.get("selection") as Record<string, unknown>) ?? {};
        const now = current.artifact as Record<string, unknown> | undefined;
        if (!now || now.artifactId !== picked.artifactId || now.artifactName !== picked.artifactName) return;
        if (now.granularity !== picked.granularity || now.detail !== picked.detail) return;
        model.set("selection", { ...current, artifact: { ...now, snapshot } });
        model.save_changes();
      },
    );
  });

  function getVisibleTabs(): string[] {
    const visible = model.get("visible_tabs") as string[] | undefined;
    const tabs = visible && visible.length > 0 ? visible : ["curated", "tree"];
    return model.get("show_tree") ? tabs : tabs.filter((tab) => tab !== "tree");
  }

  function renderTabs(): void {
    tabs.innerHTML = "";
    const activeTab = model.get("active_tab") as string;
    const visibleTabs = getVisibleTabs();
    const options = [
      // Internal value stays "curated" (it's the synced active_tab
      // default in widget.py) — only the displayed label changes, since
      // this tab is really the chronological annotation history, not a
      // curated/edited view.
      { value: "curated", label: "Annotations" },
      { value: "tree", label: "Tree" },
    ].filter((option) => visibleTabs.includes(option.value));
    // A lone Annotations tab needs no switcher.
    if (options.length < 2) return;
    tabs.appendChild(
      segmentedControl(options, activeTab, (value) => {
        model.set("active_tab", value);
        model.save_changes();
      }),
    );
  }

  // The tree is a multi-column DAG — it needs landscape space the docked
  // sidebar can't offer, so it renders into a wide overlay anchored to the
  // sidebar's right edge instead of the narrow inline body.
  const treePortal = document.createElement("div");
  treePortal.className = "pw-tree-portal";
  // anywidget scopes our stylesheet to its shadow root, which this portal
  // (deliberately mounted on document.body, outside that root) can't see —
  // so its layout has to be set inline rather than via theme.css.
  Object.assign(treePortal.style, {
    display: "none",
    position: "fixed",
    top: "0",
    right: "0",
    bottom: "0",
    zIndex: "900",
    background: matchMedia("(prefers-color-scheme: dark)").matches ? "#0F172A" : "#F8FAFC",
    color: matchMedia("(prefers-color-scheme: dark)").matches ? "#F8FAFC" : "#0F172A",
    borderLeft: `1px solid ${matchMedia("(prefers-color-scheme: dark)").matches ? "#334155" : "#E2E8F0"}`,
    padding: "16px 24px",
    // The tree column area scrolls internally (see treeContent below) so the
    // inspect pane can stay pinned at the bottom instead of scrolling away.
    overflow: "hidden",
    fontFamily: "ui-sans-serif, system-ui, sans-serif",
  });
  // Our full stylesheet (theme.css) is injected by anywidget into el's shadow
  // root and doesn't cascade out to document.body, so clone it into a
  // dedicated child that survives renderTree()'s `container.innerHTML = ""`
  // (renderTree treats the portal as its own container, styles included).
  const treePortalStyles = document.createElement("div");
  const shadowRoot = el.getRootNode();
  if (shadowRoot instanceof ShadowRoot) {
    // anywidget applies our CSS via adoptedStyleSheets (constructable
    // stylesheets), not <style> tags, so it has to be re-serialized as text.
    shadowRoot.adoptedStyleSheets.forEach((sheet) => {
      const styleTag = document.createElement("style");
      styleTag.textContent = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
      treePortalStyles.appendChild(styleTag);
    });
    shadowRoot.querySelectorAll("style").forEach((styleTag) => {
      treePortalStyles.appendChild(styleTag.cloneNode(true));
    });
  }
  treePortal.appendChild(treePortalStyles);
  const treeContent = document.createElement("div");
  Object.assign(treeContent.style, {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: "0",
  });
  treePortal.appendChild(treeContent);
  document.body.appendChild(treePortal);
  (el as HTMLElement & { _pwTreePortal?: HTMLElement })._pwTreePortal = treePortal;

  function positionTreePortal(): void {
    const rect = root.getBoundingClientRect();
    treePortal.style.left = `${rect.right}px`;
  }

  function renderBody(): void {
    drawBody();
    refreshBadges(model, [body, treeContent]);
  }

  function drawBody(): void {
    const visibleTabs = getVisibleTabs();
    let activeTab = model.get("active_tab") as string;
    if (!visibleTabs.includes(activeTab)) {
      activeTab = visibleTabs[0];
      model.set("active_tab", activeTab);
      model.save_changes();
      renderTabs();
    }
    body.innerHTML = "";
    // marimo mounts a docked-desktop and a drawer-mobile copy of this widget
    // simultaneously and toggles which one is visible via CSS breakpoints —
    // only the one currently laid out (offsetParent set) should own the portal.
    if (activeTab === "tree" && el.offsetParent !== null) {
      positionTreePortal();
      treePortal.style.display = "block";
      renderTree(treeContent, model);
      return;
    }
    treePortal.style.display = "none";
    treeContent.innerHTML = "";

    const view = document.createElement("div");
    body.appendChild(view);
    renderCurated(view, model, model.get("mode") === "analyst" ? pickBtn : undefined);
  }

  window.addEventListener("resize", () => {
    if (treePortal.style.display !== "none") positionTreePortal();
  });

  // Auto-refreshing sources push the tree every poll even when nothing
  // changed; rebuilding the whole sidebar for that destroys in-progress input
  // (e.g. a half-typed annotation), so only re-render when the tree differs.
  let lastTreeSignature = JSON.stringify(model.get("tree"));

  renderTabs();
  renderBody();

  // An anchor whose name is not shown by any cell that has run in this kernel reads "not shown now" (only with host_names): the
  // name may not have run yet after a page load, or the notebook may be at an earlier version; it is not gone from the history.
  // The chips change in place when the map of shown names changes: no redraw, so the scroll position and a card being edited are kept.
  const onNames = () => refreshBadges(model, [body, treeContent]);
  model.on("change:artifact_map", onNames);
  model.on("change:host_names", onNames);
  // A card redraws its own chips (e.g. after cancelling an edit); they are marked again as they appear.
  if (typeof MutationObserver !== "undefined") {
    const marking = el as HTMLElement & { _pwBadgeWatch?: MutationObserver };
    marking._pwBadgeWatch?.disconnect();
    marking._pwBadgeWatch = new MutationObserver(onNames);
    marking._pwBadgeWatch.observe(body, { childList: true, subtree: true });
    marking._pwBadgeWatch.observe(treeContent, { childList: true, subtree: true });
  }
  model.on("change:active_tab", () => {
    renderTabs();
    renderBody();
  });
  model.on("change:mode", () => {
    renderBody();
  });
  model.on("change:outputs_follow_cursor", renderBody);
  model.on("change:tree", () => {
    const signature = JSON.stringify(model.get("tree"));
    if (signature === lastTreeSignature) return;
    lastTreeSignature = signature;
    renderBody();
  });
  model.on("change:commits", renderBody);
  model.on("change:removed_annotations", renderBody);
  model.on("change:annotation_aliases", renderBody);
  model.on("change:edited_annotations", renderBody);
  model.on("change:replay", renderBody);
  // The composer's target line reflects the selection (e.g. when it is cleared);
  // the tree tab updates its own selection state in place, so leave it alone.
  model.on("change:selection", () => {
    if (model.get("active_tab") === "curated") renderBody();
  });
  model.on("change:export_result", () => {
    handleExportResult(model);
    renderBody();
  });

  // Charts built in marimo's Visualize tab are recorded when the panel was made with capture_charts (the page is watched only then).
  const mount = el as HTMLElement & { _pwStopCharts?: () => void };
  mount._pwStopCharts?.();
  mount._pwStopCharts = armChartCapture(model, root);
  // ... and the charts the history recorded are put back into this browser's marimo storage (one reload, only when it lacks them
  // or has them under the ids of other cells), which is then kept in step with what is recorded
  const restoring = el as HTMLElement & { _pwStopRestore?: () => void };
  restoring._pwStopRestore?.();
  // With a host map the recorded charts go back live, per table (live-restore.ts), and nothing is written to storage or reloaded.
  restoring._pwStopRestore = model.get("host_names") ? armLiveRestore(model, window as never, root) : armChartRestore(model, root);
  // A host that names the notebook's tables and charts (host_names) has them tagged on the page like show_table's.
  const hosting = el as HTMLElement & { _pwStopHost?: () => void };
  hosting._pwStopHost?.();
  hosting._pwStopHost = armHostTags(model, document, root);
  // The chat drawer sits on the page's right edge, outside this panel; the visible mount owns it (see chat-drawer.ts).
  const chatting = el as HTMLElement & { _pwStopChat?: () => void };
  chatting._pwStopChat?.();
  chatting._pwStopChat = armChatDrawer(model, el, root);
  // A provider in the kernel can drive marimo's tables through the page (table_request); once per page, whichever mount sees it first.
  const tabling = el as HTMLElement & { _pwStopTable?: () => void };
  tabling._pwStopTable?.();
  tabling._pwStopTable = armTableControl(model, root);

  armGutterAffordance(model, (selection) => {
    if (model.get("active_tab") !== "curated" && getVisibleTabs().includes("curated")) {
      model.set("active_tab", "curated");
    }
    const current = (model.get("selection") as Record<string, unknown>) ?? {};
    model.set("selection", { ...current, artifact: selection });
    model.save_changes();
    renderTabs();
    renderBody();
    body.querySelector<HTMLTextAreaElement>(".pw-composer textarea")?.focus();
  });
}

export default { render };
