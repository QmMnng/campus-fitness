/* ==========================================================================
   首页逻辑：读取本机存储统计并动态渲染支持项目与录入格式表
   ========================================================================== */

document.addEventListener("DOMContentLoaded", function () {
  renderHomeStats();
  renderHomeProjectTable();
});

function renderHomeStats() {
  $("statProjects").textContent = String(window.CAMPUS_PROJECTS.length);

  try {
    const stu = JSON.parse(localStorage.getItem(STORAGE_KEYS.student) || "null");
    if (stu && validStudentNo(stu.no) && validStudentName(stu.name)) {
      $("statStudent").textContent = "已生成";
      $("statStudent").title = stu.name + "（" + maskStudentNo(stu.no) + "）";
    }
  } catch (err) {
    $("statStudent").textContent = "未读取";
  }

  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEYS.teacherData) || "null");
    if (data && Array.isArray(data.people)) {
      $("statRoster").textContent = String(data.people.length);
    }
    if (data && Array.isArray(data.scores)) {
      $("statScores").textContent = String(data.scores.length);
    }
  } catch (err) {
    $("statRoster").textContent = "0";
    $("statScores").textContent = "0";
  }
}

function renderHomeProjectTable() {
  const tbody = $("homeProjectBody");
  tbody.replaceChildren();
  const labels = ["序号", "项目名称", "单位", "录入范围与精度", "输入示例"];

  for (let i = 0; i < window.CAMPUS_PROJECTS.length; i++) {
    const p = window.CAMPUS_PROJECTS[i];
    const tr = tbody.insertRow();
    const rangeStr =
      p.unit === "分秒"
        ? "1:00 ～ 59:59（分:秒，秒 < 60）"
        : p.min + " ～ " + p.max + "（" + (p.decimals > 0 ? "最多 1 位小数" : "整数") + "）";

    const cells = [String(i + 1), p.name, p.unit, rangeStr, p.sample];
    for (let j = 0; j < cells.length; j++) {
      const td = tr.insertCell();
      td.textContent = cells[j];
      td.setAttribute("data-label", labels[j]);
      if (j === 1) td.className = "card-title-cell nowrap";
      if (j === 4) td.className = "score-val nowrap";
    }
  }
}
