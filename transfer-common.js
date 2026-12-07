/* ==========================================================================
   调拨管理：共享逻辑（数据 / 状态机 / 权限 / 单号 / 审核页渲染）
   依赖：mock.js（MOCK.users、MOCK.transfers、MOCK.drugs、MOCK.batches）
        selection-common.js（SEL）
   ========================================================================== */
(function () {
  "use strict";

  var DATA_KEY = "TRANSFER_DATA";

  var AUDIT = {
    draft: "草稿",
    member: "待成员机构审核",
    center: "待中心药房审核",
    approved: "审核通过",
    rejected: "已拒绝"
  };

  var TRANSFER = { out: "待调拨", in: "待签收", done: "已完成" };

  /* 调拨类型：vertical 纵向（下级→上级链路）；horizontal 横向（成员机构→成员机构，中心仅审核） */
  var TYPE = { vertical: "纵向调拨", horizontal: "横向调拨" };

  var ORGS = {
    "village-1": "青河村卫生室",
    "member-1": "城东社区卫生服务中心",
    "member-2": "城西社区卫生服务中心",
    "org-c": "区域中心药房"
  };

  /* 成员机构列表：横向调拨的出库机构只能从中选择（排除发起方自身） */
  var MEMBER_ORGS = ["member-1", "member-2"];

  /* 机构层级：上级机构（用于"同意并转办"的转办机构候选） */
  var UPPER = { "village-1": "member-1", "member-1": "org-c", "member-2": "org-c", "org-c": "" };

  var BAD_REASONS = ["包装不合格", "外观质量不合格", "内在质量不合格"];

  /* ---------------- 基础数据 ---------------- */
  function load() {
    var raw = sessionStorage.getItem(DATA_KEY);
    var list = null;
    if (raw) {
      try { list = JSON.parse(raw); } catch (e) { list = null; }
    }
    if (!list) {
      list = JSON.parse(JSON.stringify(MOCK.transfers || []));
      list.push(extraSeed());
      normalize(list);
      sessionStorage.setItem(DATA_KEY, JSON.stringify(list));
    }
    return list;
  }

  function save(list) {
    sessionStorage.setItem(DATA_KEY, JSON.stringify(list));
  }

  function byId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function persist(bill) {
    var all = load();
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === bill.id) { all[i] = bill; save(all); return; }
    }
    all.push(bill);
    save(all);
  }

  /* 旧种子兼容：中文调拨状态 → 内部键；补齐申请机构 / 规格下标 / 提交时间 */
  function normalize(list) {
    list.forEach(function (b) {
      if (b.transferStatus === "待调拨") b.transferStatus = "out";
      if (b.transferStatus === "待签收") b.transferStatus = "in";
      if (b.transferStatus === "已完成") b.transferStatus = "done";
      if (!b.transferStatus) b.transferStatus = "";

      b.applyOrg = b.applyOrg || (b.createType === "village" ? "village-1" : "member-1");
      b.applyOrgName = b.applyOrgName || ORGS[b.applyOrg] || b.creatorOrg || "";
      if (b.outOrg) b.outOrgName = b.outOrgName || ORGS[b.outOrg] || "";
      /* 横向调拨在创建时即确定出库机构；旧数据按 createType 兜底 */
      if (b.createType === undefined) b.createType = (b.applyOrg === "village-1" || b.creatorOrg === "青河村卫生室") ? "village" : "member";
      b.submitTime = b.submitTime || (b.auditStatus === "draft" ? "" : b.createdAt);
      b.deleted = !!b.deleted;

      (b.items || []).forEach(function (it) {
        if (it.si === undefined || it.si === null) it.si = findSi(it);
        if (it.specCode === undefined) {
          var d = drugOf(it.drugId);
          it.specCode = d && d.specs[it.si] ? d.specs[it.si].code : "";
        }
        /* 横向调拨明细中的库存是出库机构库存，其余是申请机构库存 */
        var stockOrg = b.createType === "horizontal" ? (b.outOrg || b.applyOrg) : b.applyOrg;
        if (it.stock === undefined) it.stock = orgStock(stockOrg, it.drugId, it.si);
      });

      b.batches = b.batches || [];
      b.batches.forEach(function (g) {
        if (g.si === undefined || g.si === null) g.si = findSi(g);
        /* 已完成单据兜底：保留实收数量展示，不再生成追溯码 */
        (g.rows || []).forEach(function (r) {
          if (b.transferStatus === "done") {
            if (r.inQty === undefined) r.inQty = r.outQty;
            if (r.badQty === undefined) r.badQty = 0;
            if (!r.badReason) r.badReason = "";
          }
        });
      });

      b.records = b.records || [];

      /* 旧种子缺出/入库时间：已有单据号时按提交时间兜底，避免详情页展示「—」 */
      if (b.outCode && !b.outTime) b.outTime = b.submitTime || b.createdAt || "";
      if (b.inCode && !b.inTime) b.inTime = b.outTime || b.submitTime || b.createdAt || "";
    });
    return list;
  }

  /* 补一条「审核通过 · 待调拨（中心药房出库）」，覆盖需求要求的分支 */
  function extraSeed() {
    return {
      id: "t9", code: "DB20261021009",
      createType: "village",
      creatorId: "u1", creator: "王芳", creatorOrg: "青河村卫生室",
      applyOrg: "village-1", applyOrgName: "青河村卫生室",
      applyPharmacy: "ph-v1", applyPharmacyName: "青河村卫生室·药房",
      applyLocation: "loc-v1-A", applyLocationName: "西药柜-A1",
      shortageDesc: "头孢类药品库存不足，申请中心药房调拨。",
      createdAt: "2026-10-21 09:10", submitTime: "2026-10-21 09:10",
      auditStatus: "approved", transferStatus: "out",
      outOrg: "org-c", outOrgName: "区域中心药房",
      outPharmacy: "", outPharmacyName: "", outLocation: "", outLocationName: "",
      outCode: "", inCode: "", nextStep: "center-review",
      items: [
        { drugId: "d5", si: 0, drugCode: "1210500305", drugName: "头孢呋辛酯片", specCode: "1010400501", spec: "0.25g * 12片/盒", stock: 6, applyQty: 20 }
      ],
      batches: [], records: [
        { node: "提交", person: "王芳", org: "青河村卫生室", result: "已提交", opinion: "—", time: "2026-10-21 09:10" },
        { node: "成员机构审核", person: "李强", org: "城东社区卫生服务中心", result: "同意", opinion: "同意，转中心药房审核。", time: "2026-10-22 09:05" },
        { node: "中心药房审核", person: "赵敏", org: "区域中心药房", result: "同意", opinion: "—", time: "2026-10-23 10:20" }
      ]
    };
  }

  /* ---------------- 药品 / 规格 ---------------- */
  /* 从规格标题提取最小包装单位（如 "0.25g * 24粒/盒" → 盒、"1kg/袋" → 袋） */
  function unitOfSpec(title) {
    var m = /\/\s*([^/\s]+)\s*$/.exec(title || "");
    return m ? m[1] : "";
  }

  function drugOf(drugId) {
    for (var i = 0; i < MOCK.drugs.length; i++) {
      if (MOCK.drugs[i].id === drugId) return MOCK.drugs[i];
    }
    return null;
  }

  function findSi(it) {
    var d = drugOf(it.drugId);
    if (d) {
      for (var i = 0; i < d.specs.length; i++) {
        if (it.specCode && d.specs[i].code === it.specCode) return i;
        if (it.spec && d.specs[i].title === it.spec) return i;
      }
    }
    return 0;
  }

  function specList() {
    var out = [];
    MOCK.drugs.forEach(function (d) {
      d.specs.forEach(function (s, si) {
    out.push({
      key: d.id + "_" + si, drugId: d.id, si: si,
      drugCode: d.code, drugName: d.name,
      specCode: s.code, spec: s.title, kind: d.kind,
      minUnit: unitOfSpec(s.title)
    });
      });
    });
    return out;
  }

  function specByKey(key) {
    var arr = specList();
    for (var i = 0; i < arr.length; i++) if (arr[i].key === key) return arr[i];
    return null;
  }

  /* 规格下的生产企业名称列表 */
  function vendorNamesOf(drugId, si) {
    var d = drugOf(drugId);
    var sp = d && d.specs[si];
    return ((sp && sp.vendors) || []).map(function (v) { return v.name; });
  }

  /* 规格 × 生产企业 展开列表：药品明细细化到生产企业（同规格不同厂商为不同明细行） */
  function specPickList() {
    var out = [];
    specList().forEach(function (s) {
      var vendors = vendorNamesOf(s.drugId, s.si);
      if (!vendors.length) vendors = ["—"];
      vendors.forEach(function (v, vi) {
        out.push({ pkey: s.key + "_" + vi, spec: s, vendor: v });
      });
    });
    return out;
  }

  function specByPkey(pkey) {
    var arr = specPickList();
    for (var i = 0; i < arr.length; i++) if (arr[i].pkey === pkey) return arr[i];
    return null;
  }

  function batchesOf(drugId, si) {
    return (MOCK.batches && MOCK.batches[drugId + "_" + si]) || [];
  }

  /* 机构某规格总库存（演示用确定性数值） */
  function orgStock(org, drugId, si) {
    var s = String(org || "") + "_" + drugId + "_" + si;
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 997;
    return h % 48;
  }

  /* ---------------- 登录 / 机构 ---------------- */
  function user() {
    var u = SEL.currentUser();
    if (u) return u;
    for (var i = 0; i < MOCK.users.length; i++) {
      if (MOCK.users[i].account === "wangfang") {
        var c = MOCK.users[i];
        u = { id: c.id, account: c.account, name: c.name, org: c.org, role: c.role, roleName: c.roleName };
        SEL.login(u);
        return u;
      }
    }
    return null;
  }

  function orgKey(u) {
    if (!u) return "";
    if (u.role === "village") return "village-1";
    if (u.role === "member") {
      /* 登录会话仅携带机构名，按名称区分两家成员机构（城东/城西） */
      if (u.orgKey) return u.orgKey;
      if (u.org && u.org.indexOf("城西") >= 0) return "member-2";
      return "member-1";
    }
    if (u.role === "center" || u.role === "pharmacist") return "org-c";
    return "";
  }

  /* 横向调拨可选出库机构：全部成员机构，排除发起方自身（村室/中心药房不参与） */
  function memberOrgs(excludeKey) {
    return MEMBER_ORGS.filter(function (k) { return k !== excludeKey; });
  }

  function isHorizontal(b) { return b.createType === "horizontal"; }

  function orgName(key) { return ORGS[key] || "—"; }

  /* 库位全量：取机构下所有库位的并集（不再做上级级联） */
  function locationsOfOrg(key) {
    var seen = {}, out = [];
    ((MOCK.pharmacies && MOCK.pharmacies[key]) || []).forEach(function (p) {
      ((MOCK.locations && MOCK.locations[p.id]) || []).forEach(function (l) {
        if (!seen[l.id]) { seen[l.id] = 1; out.push(l); }
      });
    });
    return out;
  }

  function locationNameOfOrg(key, locId) {
    var out = "";
    locationsOfOrg(key).forEach(function (l) { if (l.id === locId) out = l.name; });
    return out;
  }

  /* ---------------- 权限（角色 × 状态 × 操作） ---------------- */
  function isCreator(b, u) { return b.creatorId === u.id; }

  function isMemberAuditor(b, u) {
    return b.auditStatus === "member" && u.role === "member" && b.createType === "village";
  }

  function isCenterAuditor(b, u) {
    return b.auditStatus === "center" && u.role === "center";
  }

  function canOutbound(b, u) {
    return b.auditStatus === "approved" && b.transferStatus === "out" &&
      b.outOrg !== "" && orgKey(u) === b.outOrg;
  }

  function canInbound(b, u) {
    return b.auditStatus === "approved" && b.transferStatus === "in" && orgKey(u) === b.applyOrg;
  }

  function canEdit(b, u) {
    return isCreator(b, u) && (b.auditStatus === "draft" || b.auditStatus === "rejected");
  }

  function canWithdraw(b, u) {
    return isCreator(b, u) && (b.auditStatus === "member" || b.auditStatus === "center");
  }

  function related(b, u) {
    if (b.deleted) return false;
    var key = orgKey(u);
    if (b.creatorId === u.id) return true;
    if (b.applyOrg === key || b.outOrg === key) return true;
    if (b.auditStatus === "member" && u.role === "member") return true;
    if (b.auditStatus === "center" && u.role === "center") return true;
    return b.records.some(function (r) { return r.person && r.person === u.name; });
  }

  /* 列表操作按钮：按「角色 × 状态」矩阵渲染 */
  function actionsFor(b, u) {
    var acts = [{ key: "view", label: "查看" }];
    if (canEdit(b, u)) {
      acts.push({ key: "edit", label: "编辑" });
      acts.push({ key: "submit", label: "提交" });
      acts.push({ key: "delete", label: "删除", danger: true });
    }
    if (canWithdraw(b, u)) acts.push({ key: "withdraw", label: "撤回" });
    if (isMemberAuditor(b, u)) acts.push({ key: "audit", label: "审核" });
    if (isCenterAuditor(b, u)) acts.push({ key: "audit", label: "审核" });
    if (canOutbound(b, u)) acts.push({ key: "outbound", label: "出库" });
    if (canInbound(b, u)) acts.push({ key: "inbound", label: "入库" });
    return acts;
  }

  /* ---------------- 审批记录 / 状态流转 ---------------- */
  function addRecord(b, node, person, org, result, opinion) {
    b.records.push({
      node: node, person: person, org: org || "—",
      result: result, opinion: opinion || "—", time: SEL.fmtNow()
    });
  }

  function submitBill(b) {
    /* 纵向：村室发 → 成员机构审核，成员机构发 → 中心审核；
       横向：成员机构互调，无成员机构审核节点，直接进中心药房审核 */
    b.auditStatus = b.createType === "village" ? "member" : "center";
    b.transferStatus = "";
    b.submitTime = SEL.fmtNow();
    addRecord(b, "提交", b.creator, b.applyOrgName || b.creatorOrg, "已提交", "—");
  }

  function withdrawBill(b) {
    b.auditStatus = "draft";
    addRecord(b, "撤回", b.creator, b.applyOrgName || b.creatorOrg, "已撤回", "—");
  }

  /* ---------------- 单号 ---------------- */
  function ymd() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function seqCode(list, prefix, field) {
    var p = prefix + ymd();
    var max = 0;
    list.forEach(function (b) {
      var code = field ? b[field] : b.code;
      if (code && code.indexOf(p) === 0) {
        var n = parseInt(code.slice(p.length), 10);
        if (n > max) max = n;
      }
    });
    var seq = String(max + 1);
    while (seq.length < 3) seq = "0" + seq;
    return p + seq;
  }

  function newCode(list) { return seqCode(list, "DB"); }
  /* 横向调拨单号：HB 前缀，与纵向 DB 区分 */
  function newHCode(list) { return seqCode(list, "HB"); }
  function newOutCode(list) { return seqCode(list, "CK", "outCode"); }
  function newInCode(list) { return seqCode(list, "RK", "inCode"); }

  /* ---------------- 计算 ---------------- */
  function money(n) {
    n = Math.round((Number(n) || 0) * 100) / 100;
    return n.toFixed(2);
  }
  function intVal(v) {
    return /^\d+$/.test(String(v).trim()) ? parseInt(v, 10) : NaN;
  }
  function allocated(g) {
    var sum = 0;
    (g.rows || []).forEach(function (r) { sum += Number(r.outQty) || 0; });
    return sum;
  }
  function outSums(b) {
    var qty = 0, purchase = 0, retail = 0;
    (b.batches || []).forEach(function (g) {
      (g.rows || []).forEach(function (r) {
        var q = Number(r.outQty) || 0;
        qty += q;
        purchase += q * (Number(r.purchase) || 0);
        retail += q * (Number(r.retail) || 0);
      });
    });
    return { qty: qty, purchase: money(purchase), retail: money(retail) };
  }
  function inSums(b) {
    var totalIn = 0, totalBad = 0, purchase = 0, retail = 0;
    (b.batches || []).forEach(function (g) {
      (g.rows || []).forEach(function (r) {
        var iq = Number(r.inQty) || 0;
        var bq = Number(r.badQty) || 0;
        var good = Math.max(0, iq - bq);
        totalIn += iq;
        totalBad += bq;
        purchase += good * (Number(r.purchase) || 0);
        retail += good * (Number(r.retail) || 0);
      });
    });
    return {
      totalIn: totalIn, totalBad: totalBad, good: totalIn - totalBad,
      purchase: money(purchase), retail: money(retail)
    };
  }

  /* ---------------- 审核页（成员机构 / 中心药房共用） ---------------- */
  function mountAudit(kind) {
    var $ = SEL.$;
    var esc = SEL.esc;
    var u = user();
    if (!u) return;

    var bill = byId(load(), SEL.qs("id"));
    if (!bill) { location.href = "transfer.html"; return; }

    var isMember = kind === "member";
    var isH = isHorizontal(bill);
    var allowed = isMember ? isMemberAuditor(bill, u) : isCenterAuditor(bill, u);
    if (!allowed) { location.href = "transfer-detail.html?id=" + bill.id; return; }

    var pageTitle = isMember ? "成员机构审核" : "中心药房审核";

    function renderInfo() {
      $("infoGrid").innerHTML =
        item("申请机构", bill.applyOrgName) +
        (isH ? item("出库机构", bill.outOrgName) : item("申请库位", bill.applyLocationName)) +
        (isH ? item("申请库位", bill.applyLocationName) : "") +
        item("提交人", bill.creator) +
        item("提交时间", bill.submitTime) +
        item("审核状态", AUDIT[bill.auditStatus]) +
        '<div class="form-item span-2of4">' + label(isH ? "调拨说明" : "缺药说明") +
          '<span class="text-value">' + esc(bill.shortageDesc || "—") + "</span></div>";
    }
    function item(l, v) {
      return '<div class="form-item">' + label(l) + '<span class="text-value">' + esc(v || "—") + "</span></div>";
    }
    function label(l) {
      return '<span class="form-label">' + esc(l) + "</span>";
    }

    function renderItems() {
      $("itemBody").innerHTML = bill.items.map(function (it) {
        return "<tr>" +
          "<td>" + esc(it.drugName) + "</td>" +
          "<td>" + esc(it.drugCode) + "</td>" +
          "<td>" + esc(it.spec) + "</td>" +
          '<td class="cell-ellipsis" title="' + esc(it.vendor || "—") + '">' + esc(it.vendor || "—") + "</td>" +
          '<td class="num">' + it.stock + "</td>" +
          '<td class="num">' + it.applyQty + "</td>" +
        "</tr>";
      }).join("");
      $("itemCount").textContent = "（" + bill.items.length + "）";
    }

    function renderRecords() {
      $("recordBody").innerHTML = bill.records.length
        ? bill.records.map(function (r) {
            return "<tr>" +
              "<td>" + esc(r.node) + "</td>" +
              "<td>" + esc(r.person) + "</td>" +
              "<td>" + esc(r.org) + "</td>" +
              "<td>" + esc(r.result) + "</td>" +
              '<td><div class="cell-ellipsis" title="' + esc(r.opinion) + '">' + esc(r.opinion) + "</div></td>" +
              "<td>" + esc(r.time) + "</td>" +
            "</tr>";
          }).join("")
        : '<tr><td colspan="6" class="pa-empty">暂无审批记录</td></tr>';
    }

    /* 转办机构候选：沿机构树向上取上级机构（村室 → 成员机构 → 区域中心药房） */
    function forwardOrgs() {
      var cur = orgKey(u);
      var up = UPPER[cur] || "";
      var list = [];
      if (up && up !== cur) list.push(up);
      if (!list.length && cur !== "org-c") list.push("org-c");
      return list;
    }

    function renderFoot() {
      $("detailCard").classList.add("has-foot");
      $("pageFoot").innerHTML =
        '<div class="tr-audit-row">' +
          '<span class="tr-audit-label"><span class="req">*</span>审核结果</span>' +
          '<div class="tr-audit-ctrl">' +
            '<label class="radio"><input type="radio" name="decision" value="pass" checked><span>同意</span></label>' +
            '<label class="radio"><input type="radio" name="decision" value="reject"><span>拒绝</span></label>' +
            (isMember
              ? '<label class="radio"><input type="radio" name="decision" value="forward"><span>同意并转办</span></label>'
              : "") +
          "</div>" +
        "</div>" +
        (isMember ? '<div class="tr-audit-row" id="rowForward" style="display:none;">' +
          '<span class="tr-audit-label"><span class="req">*</span>转办机构</span>' +
          '<div class="tr-audit-ctrl">' +
            '<select class="select tr-forward-sel" id="fForwardOrg">' +
              forwardOrgs().map(function (k) {
                return '<option value="' + k + '">' + ORGS[k] + "</option>";
              }).join("") +
            "</select>" +
            '<span class="tr-forward-tip">转办后由该机构审核，同意即办结</span>' +
          "</div>" +
        "</div>" : "") +
        '<div class="tr-audit-row is-textarea">' +
          '<span class="tr-audit-label"><span class="req">*</span>审核意见说明</span>' +
          '<textarea class="textarea" id="fOpinion" maxlength="200" placeholder="拒绝或转办时必填，同意时选填"></textarea>' +
        "</div>" +
        '<div class="tr-audit-row tr-audit-btns">' +
          '<button class="btn" data-cancel="1">取消</button>' +
          '<button class="btn btn-primary" id="btnAuditSubmit">提交</button>' +
        "</div>";

      $("fOpinion").addEventListener("input", function () { this.classList.remove("is-invalid"); });
      [].slice.call($("pageFoot").querySelectorAll('input[name="decision"]')).forEach(function (r) {
        r.addEventListener("change", function () {
          $("fOpinion").classList.remove("is-invalid");
          var row = $("rowForward");
          if (row) row.style.display = this.value === "forward" ? "flex" : "none";
        });
      });
      $("btnAuditSubmit").addEventListener("click", decide);
      $("pageFoot").querySelector("[data-cancel]").addEventListener("click", goBack);
    }

    function decide() {
      var choice = $("pageFoot").querySelector('input[name="decision"]:checked');
      var decision = choice ? choice.value : "pass";
      var opinionEl = $("fOpinion");
      var opinion = opinionEl.value.trim();
      if (decision === "reject" && !opinion) {
        opinionEl.classList.add("is-invalid");
        SEL.toast("拒绝时必须填写审核意见说明");
        return;
      }

      var node = isMember ? "成员机构审核" : "中心药房审核";
      if (decision === "reject") {
        bill.auditStatus = "rejected";
        bill.nextStep = "";
        bill.forwardOrg = "";
        bill.forwardOrgName = "";
        addRecord(bill, node, u.name, u.org, "拒绝", opinion);
      } else if (decision === "forward") {
        /* 同意并转办：转给指定机构承接下一级审核（不计入本机构的办结） */
        var target = ($("fForwardOrg") || {}).value || "";
        bill.auditStatus = "center";
        bill.nextStep = "center-review";
        bill.forwardOrg = target;
        bill.forwardOrgName = ORGS[target] || "";
        addRecord(
          bill, node, u.name, u.org, "同意并转办",
          "转办至" + (ORGS[target] || "—") + (opinion ? "；" + opinion : "")
        );
      } else if (isH) {
        /* 横向调拨：中心审核是唯一审核节点，出库机构在创建时已确定，
           通过后由出库机构（成员机构）执行出库 */
        bill.auditStatus = "approved";
        bill.transferStatus = "out";
        bill.nextStep = "direct-outbound";
        addRecord(bill, node, u.name, u.org, "同意", opinion);
      } else if (isMember) {
        /* 成员机构审核通过：同意即办结，由本机构直接出库 */
        bill.auditStatus = "approved";
        bill.transferStatus = "out";
        bill.outOrg = orgKey(u);
        bill.outOrgName = ORGS[bill.outOrg];
        bill.nextStep = "direct-outbound";
        addRecord(bill, node, u.name, u.org, "同意（直接出库）", opinion);
      } else {
        bill.auditStatus = "approved";
        bill.transferStatus = "out";
        bill.outOrg = orgKey(u);
        bill.outOrgName = ORGS[bill.outOrg];
        bill.nextStep = "direct-outbound";
        addRecord(bill, node, u.name, u.org, "同意", opinion);
      }
      persist(bill);
      SEL.toast(
        decision === "reject" ? "已拒绝，调拨单退回发起人"
          : decision === "forward" ? "已通过并转办至" + (bill.forwardOrgName || "指定机构")
          : "审核已通过"
      );
      setTimeout(goBack, 600);
    }

    function goBack() { location.href = "transfer.html"; }

    $("headCode").textContent = "调拨单号：" + bill.code;
    $("headStatus").textContent = "审核状态：" + AUDIT[bill.auditStatus];
    $("pageTitle").textContent = pageTitle;
    $("tabName").textContent = pageTitle;
    document.title = pageTitle + " " + bill.code + " · 区域药房协同管理系统";
    $("btnBack").addEventListener("click", goBack);
    $("tabClose").addEventListener("click", goBack);
    SEL.renderHeaderUser(u);
    SEL.bindNav();

    renderInfo();
    renderItems();
    renderRecords();
    renderFoot();
    bindJump();
  }

  /* 详情页 / 审核页：页签快速定位滚动 */
  function bindJump() {
    var $ = SEL.$;
    var body = $("detailBody");
    var tabs = $("jumpTabs");
    if (!body || !tabs) return;

    function setActive(name) {
      [].slice.call(tabs.children).forEach(function (t) {
        t.classList.toggle("active", t.getAttribute("data-jump") === name);
      });
    }
    function jumpTo(name) {
      var top = 0;
      if (name === "records") {
        top = $("secRecords").getBoundingClientRect().top
          - body.getBoundingClientRect().top + body.scrollTop;
      }
      body.scrollTo({ top: top, behavior: "auto" });
      setActive(name);
    }
    tabs.addEventListener("click", function (e) {
      var tab = e.target.closest(".page-tab");
      if (tab) jumpTo(tab.getAttribute("data-jump"));
    });
    body.addEventListener("scroll", function () {
      var offset = $("secRecords").getBoundingClientRect().top - body.getBoundingClientRect().top;
      var atBottom = body.scrollTop > 0 &&
        body.scrollTop >= body.scrollHeight - body.clientHeight - 2;
      setActive(offset <= 24 || atBottom ? "records" : "top");
    });
  }

  window.TR = {
    AUDIT: AUDIT, TRANSFER: TRANSFER, ORGS: ORGS, BAD_REASONS: BAD_REASONS,
    TYPE: TYPE, MEMBER_ORGS: MEMBER_ORGS,
    load: load, save: save, byId: byId, persist: persist,
    user: user, orgKey: orgKey, orgName: orgName,
    memberOrgs: memberOrgs, isHorizontal: isHorizontal,
    locationsOfOrg: locationsOfOrg, locationNameOfOrg: locationNameOfOrg,
    isCreator: isCreator, isMemberAuditor: isMemberAuditor, isCenterAuditor: isCenterAuditor,
    canEdit: canEdit, canWithdraw: canWithdraw, canOutbound: canOutbound, canInbound: canInbound,
    related: related, actionsFor: actionsFor,
    addRecord: addRecord, submitBill: submitBill, withdrawBill: withdrawBill,
    newCode: newCode, newHCode: newHCode, newOutCode: newOutCode, newInCode: newInCode,
    money: money, intVal: intVal,
    allocated: allocated, outSums: outSums, inSums: inSums,
    drugOf: drugOf, specList: specList, specByKey: specByKey, unitOfSpec: unitOfSpec,
    vendorNamesOf: vendorNamesOf, specPickList: specPickList, specByPkey: specByPkey,
    batchesOf: batchesOf, orgStock: orgStock,
    mountAudit: mountAudit, bindJump: bindJump
  };
})();
