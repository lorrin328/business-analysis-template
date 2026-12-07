// data-integration.js - API loading, fallback conversion, and dashboard refresh
// ---------- API Integration ----------
    // 如需手动指定后端地址，取消下面一行的注释并修改：
    // const BACKEND_URL = 'http://your-server-ip:45679';
    const API_BASE = typeof BACKEND_URL !== 'undefined' ? BACKEND_URL
      : (window.location.protocol === 'file:' ? 'http://localhost:45679' : '');
    window.API_BASE = API_BASE;

    let apiData = { kpi: null, platform: null, team: null, product: null };
    const apiCache = {};
    let dashboardLoadGeneration = 0;
    let apiAvailable = false;
    const ALLOW_LOCAL_FALLBACK = (
      window.location.protocol === 'file:' ||
      ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname) ||
      new URLSearchParams(window.location.search).get('localFallback') === '1'
    );
    window.ALLOW_LOCAL_FALLBACK = ALLOW_LOCAL_FALLBACK;
    let selectedAsOf = null;
    let dashboardRange = {
      rangeType: 'ytd', startDate: '', endDate: '', label: '', latestDataDate: '',
      targetMode: 'year', precision: {}
    };
    window.getDashboardAsOf = () => dashboardRange.endDate || selectedAsOf;
    window.getDashboardRange = () => ({ ...dashboardRange });
    window.getPlatformTrendPeriod = year => apiCache[dashboardCacheKey(year)]?.platform?.period || null;

    function dashboardAsOfQuery(prefix = '&') {
      const params = appendDashboardRange(new URLSearchParams());
      const query = params.toString();
      return query ? `${prefix}${query}` : '';
    }

    function appendDashboardAsOf(params) {
      return appendDashboardRange(params);
    }

    function appendDashboardRange(params) {
      params.set('rangeType', dashboardRange.rangeType || 'ytd');
      if (dashboardRange.startDate) params.set('startDate', dashboardRange.startDate);
      if (dashboardRange.endDate) {
        params.set('endDate', dashboardRange.endDate);
        params.set('asOf', dashboardRange.endDate);
      }
      return params;
    }
    window.appendDashboardRange = appendDashboardRange;

    function dashboardCacheKey(year) {
      return `${year}::${dashboardRange.rangeType}::${dashboardRange.startDate || ''}::${dashboardRange.endDate || 'default'}`;
    }

    function clearDashboardApiCache() {
      ++dashboardLoadGeneration;
      Object.keys(apiCache).forEach(key => delete apiCache[key]);
      if (typeof window.clearPlatformTrendDailyCache === 'function') {
        window.clearPlatformTrendDailyCache();
      }
    }

    function syncDashboardAsOf(context, period) {
      if (period) {
        dashboardRange = {
          ...dashboardRange,
          rangeType: period.rangeType || dashboardRange.rangeType,
          startDate: period.startDate || '',
          endDate: period.endDate || '',
          label: period.label || '',
          latestDataDate: period.latestDataDate || '',
          targetMode: period.targetMode || 'none',
          precision: period.precision || {}
        };
      }
      if (context?.selectedDate) selectedAsOf = context.selectedDate;
      if (!selectedAsOf && dashboardRange.endDate) selectedAsOf = dashboardRange.endDate;
      window.selectedAsOf = selectedAsOf;
      window.dashboardRange = { ...dashboardRange };
    }

    function formatAsOfDate(value) {
      if (!value) return '--';
      const parts = String(value).split('-');
      if (parts.length !== 3) return value;
      return `${parts[0]}年${Number(parts[1])}月${Number(parts[2])}日`;
    }

    function setDataSourceStatus(kind, message) {
      let el = document.getElementById('dataSourceStatus');
      const header = document.querySelector('.header');
      if (!el && header) {
        el = document.createElement('span');
        el.id = 'dataSourceStatus';
        el.className = 'tag';
        header.querySelector('.header-actions')?.prepend(el);
      }
      if (!el) return;
      el.textContent = message || '';
      el.style.display = message ? '' : 'none';
      el.style.color = kind === 'fallback' ? '#fbbf24' : '#93a4bd';
      el.style.borderColor = kind === 'fallback' ? 'rgba(245,158,11,0.45)' : 'rgba(148,163,184,0.3)';
      el.style.background = kind === 'fallback' ? 'rgba(245,158,11,0.12)' : 'rgba(148,163,184,0.08)';
    }

    if (!ALLOW_LOCAL_FALLBACK) {
      try {
        if (productData) {
          productData.premium = [];
          productData.count = [];
        }
        if (productFallbackData) {
          Object.keys(productFallbackData).forEach(key => delete productFallbackData[key]);
        }
        if (teamMock) {
          Object.keys(teamMock).forEach(key => delete teamMock[key]);
        }
      } catch (e) {
        console.error('clear local fallback seed failed:', e);
      }
    }

    function clearRuntimeFallbackYear(year) {
      if (ALLOW_LOCAL_FALLBACK) {
        setDataSourceStatus('fallback', '开发环境：本地兜底数据');
        return;
      }
      setDataSourceStatus('fallback', `服务端数据加载失败：${year}年数据未展示`);
    }

    function buildProductQuery(year) {
      const params = new URLSearchParams();
      params.set('dimension', 'product_mix');
      params.set('includeTransform', productFilters.transform ? 'true' : 'false');
      params.set('includeJingdai', productFilters.jingdai ? 'true' : 'false');
      const transformLines = Object.keys(productFilters.transformLines).filter(k => productFilters.transformLines[k]);
      if (productFilters.transform) params.set('transformLines', transformLines.length > 0 ? transformLines.join(',') : '__none__');
      const selectedOrgs = Object.keys(productFilters.jingdaiOrgs).filter(k => productFilters.jingdaiOrgs[k]);
      if (productFilters.orgsInitialized) params.set('jingdaiOrgs', selectedOrgs.length > 0 ? selectedOrgs.join(',') : '__none__');
      // New: org filter, time dim, metric
      if (productFilters.orgs && !productFilters.orgs['all']) {
        const o = Object.keys(productFilters.orgs).filter(k => k !== 'all' && productFilters.orgs[k]);
        params.set('orgs', o.length > 0 ? o.join(',') : '__none__');
      }
      if (productFilters.timeDim && productFilters.timeDim !== 'year') {
        const months = typeof getProductSelectedMonths === 'function'
          ? getProductSelectedMonths()
          : (productFilters.selectedMonths?.[productFilters.timeDim] || []);
        if (months.length > 0) params.set('months', months.join(','));
      }
      if (productFilters.metric && productFilters.metric !== 'qj') params.set('metric', productFilters.metric);
      params.set('year', String(year));
      appendDashboardAsOf(params);
      return `/api/product-analysis?${params.toString()}`;
    }

    async function fetchAPIData(year, options = {}) {
      const generation = dashboardLoadGeneration;
      const updateContext = options.updateKpi !== false;
      const isCurrent = () => generation === dashboardLoadGeneration
        && (!updateContext || Number(selectedYear) === Number(year));
      try {
        let kpi = null;
        try {
          kpi = unwrapApiResponse(await fetchJson(`/api/kpi?year=${year}${dashboardAsOfQuery()}`, { method: 'GET' }));
          if (!isCurrent()) return false;
          if (updateContext) syncDashboardAsOf(kpi?.as_of, kpi?.period);
        } catch (e) {
          kpi = null;
        }

        const rangeKey = dashboardCacheKey(year);
        const [platform, team] = await Promise.all([
          fetchJson(`/api/platform-data?year=${year}${dashboardAsOfQuery()}`, { method: 'GET' }).then(unwrapApiResponse),
          fetchJson(`/api/platform-data?year=${year}`, { method: 'GET' }).then(unwrapApiResponse)
        ]);

        let product = null;
        const productSequence = productRequestSequence;
        try {
          product = unwrapApiResponse(await fetchJson(buildProductQuery(year), { method: 'GET' }));
        } catch (e) {
          product = null;
        }

        if (!isCurrent() || rangeKey !== dashboardCacheKey(year)) return false;
        if (productSequence !== productRequestSequence) product = apiData.product;
        apiCache[rangeKey] = { platform, team, kpi, product };
        if (updateContext) {
          apiData.platform = platform;
          apiData.kpi = kpi;
          apiData.product = product;
        }
        apiAvailable = true;
        setDataSourceStatus('server', '');
        return true;
      } catch (e) {
        if (!isCurrent()) return false;
        apiAvailable = false;
        if (updateContext) {
          apiData = { kpi: null, platform: null, team: null, product: null };
          productData.premium = [];
          productData.count = [];
          if (typeof renderProductTopTable === 'function') renderProductTopTable([]);
        }
        clearRuntimeFallbackYear(year);
        return false;
      }
    }

    function getLatestMonthForYear(year) {
      const period = apiCache[dashboardCacheKey(year)]?.platform?.period;
      if (period?.endCutoff?.month) return period.endCutoff.month;
      const pm = platformMock[year];
      const data = pm && pm.year && pm.year.qj;
      if (!data) return 12;
      const channels = Object.keys(data);
      for (let i = 11; i >= 0; i--) {
        if (channels.some(ch => data[ch][i] !== null && data[ch][i] !== undefined)) {
          return i + 1;
        }
      }
      return 12;
    }

    function updateCutoffLabel(year) {
      const el = document.getElementById('dataCutoff');
      const note = document.getElementById('dataCutoffNote');
      if (!el) return;
      const asOfContext = apiData?.kpi?.as_of;
      const period = apiData?.kpi?.period;
      syncDashboardAsOf(asOfContext, period);
      syncDashboardRangeControls(year);
      if (apiData?.kpi?.data_available === false) {
        el.textContent = `统计范围：${year}年暂无已导入数据`;
        if (note) note.style.display = 'none';
        return;
      }
      if (note) {
        const precision = dashboardRange.precision || {};
        const precisionText = precision.premium === 'day'
          ? '保费、产品、交费期间按日统计；人力和价值按月统计。'
          : '当前部分指标只能按月统计。';
        const warningText = period?.warningText || asOfContext?.warningText || '';
        note.textContent = [precisionText, warningText].filter(Boolean).join(' ');
        note.style.display = '';
      }
      if (dashboardRange.label) {
        el.textContent = `统计范围：${dashboardRange.label}`;
        return;
      }
      const cutoff = apiData?.kpi?.daily_cutoff;
      if (cutoff?.use_daily && cutoff.month && cutoff.day) {
        el.textContent = `统计范围：${year}年累计至${cutoff.month}月${cutoff.day}日`;
        return;
      }
      if (apiAvailable || ALLOW_LOCAL_FALLBACK) {
        const latest = getLatestMonthForYear(year);
        el.textContent = `统计范围：${year}年累计至${latest}月`;
        return;
      }
      el.textContent = '统计范围：--';
    }

    async function switchDashboardAsOf(value) {
      if (!value) return;
      dashboardRange = { ...dashboardRange, rangeType: 'day', startDate: value, endDate: value, label: '' };
      selectedAsOf = value;
      const typeSelect = document.getElementById('dashboardRangeType');
      const endInput = document.getElementById('dashboardRangeEnd');
      if (typeSelect) typeSelect.value = 'day';
      if (endInput) endInput.value = value;
      setRangeControlVisibility();
      await applyDashboardRange();
    }
    window.switchDashboardAsOf = switchDashboardAsOf;

    function setRangeControlVisibility() {
      const type = document.getElementById('dashboardRangeType')?.value || dashboardRange.rangeType;
      const month = document.getElementById('dashboardRangeMonth');
      const start = document.getElementById('dashboardRangeStart');
      const end = document.getElementById('dashboardRangeEnd');
      if (month) month.hidden = type !== 'month';
      if (start) start.hidden = type !== 'custom';
      if (end) end.hidden = type === 'month';
    }

    function syncDashboardRangeControls(year) {
      const yearSelect = document.getElementById('rangeYearSelect');
      const typeSelect = document.getElementById('dashboardRangeType');
      const monthInput = document.getElementById('dashboardRangeMonth');
      const startInput = document.getElementById('dashboardRangeStart');
      const endInput = document.getElementById('dashboardRangeEnd');
      const currentYear = String(year || selectedYear || DEFAULT_DASHBOARD_YEAR);
      if (yearSelect && !Array.from(yearSelect.options).some(option => option.value === currentYear)
          && typeof buildRecentYearOptions === 'function') {
        yearSelect.innerHTML = buildRecentYearOptions(currentYear);
      }
      if (yearSelect) yearSelect.value = currentYear;
      if (typeSelect) typeSelect.value = dashboardRange.rangeType || 'ytd';
      if (monthInput && dashboardRange.endDate) monthInput.value = dashboardRange.endDate.slice(0, 7);
      if (startInput) startInput.value = dashboardRange.startDate || '';
      if (endInput) endInput.value = dashboardRange.endDate || '';
      setRangeControlVisibility();
    }

    async function applyDashboardRange() {
      const year = document.getElementById('rangeYearSelect')?.value || selectedYear || DEFAULT_DASHBOARD_YEAR;
      const rangeType = document.getElementById('dashboardRangeType')?.value || dashboardRange.rangeType || 'ytd';
      const monthValue = document.getElementById('dashboardRangeMonth')?.value || '';
      let startDate = document.getElementById('dashboardRangeStart')?.value || '';
      let endDate = document.getElementById('dashboardRangeEnd')?.value || '';
      if (rangeType === 'month' && monthValue) {
        startDate = `${monthValue}-01`;
        endDate = `${monthValue}-01`;
      } else if (rangeType === 'day') {
        startDate = endDate;
      } else if (rangeType === 'ytd') {
        startDate = `${year}-01-01`;
      }
      if (rangeType === 'custom' && (!startDate || !endDate)) {
        alert('请选择开始日期和结束日期');
        return;
      }
      dashboardRange = { ...dashboardRange, rangeType, startDate, endDate, label: '' };
      selectedAsOf = endDate || null;
      window.selectedAsOf = selectedAsOf;
      window.dashboardRange = { ...dashboardRange };
      await refreshDashboardRange(year);
    }
    window.applyDashboardRange = applyDashboardRange;

    async function refreshDashboardRange(year) {
      clearDashboardApiCache();
      const generation = dashboardLoadGeneration;
      const platformYear = String(year);
      selectedYear = platformYear;
      const mainYearSelect = document.getElementById('yearSelect');
      if (mainYearSelect) {
        if (!Array.from(mainYearSelect.options).some(option => option.value === platformYear)) {
          mainYearSelect.innerHTML = buildRecentYearOptions(platformYear);
        }
        mainYearSelect.value = platformYear;
      }
      await fetchTargetData(platformYear);
      if (generation !== dashboardLoadGeneration) return;
      if (selectedTeamYear && selectedTeamYear !== platformYear) {
        await loadYearFromApi(selectedTeamYear, { updateKpi: false, updateProduct: false });
      }
      await loadYearFromApi(platformYear, { updateKpi: true, updateProduct: true });
      if (generation !== dashboardLoadGeneration) return;
      updateCutoffLabel(platformYear);
      if (typeof updatePlatformScopeNote === 'function') updatePlatformScopeNote();
      await refreshPlatformChart();
      productChart.setOption(getPieOption(currentPieType), true);
      teamChart.setOption(getTeamOption(), true);
      if (typeof refreshTeamEnhancedPanel === 'function') refreshTeamEnhancedPanel();
      payPeriodFilters.year = platformYear;
      if (typeof renderPayPeriodTimeControls === 'function') renderPayPeriodTimeControls();
      if (typeof renderPlatformMonthFilter === 'function') renderPlatformMonthFilter();
      if (typeof renderProductMonthFilter === 'function') renderProductMonthFilter();
      await fetchPayPeriodData(platformYear);
      await fetchOrgKpiData(platformYear);
      updateKPICards();
    }

    async function selectDashboardYear(year) {
      selectedAsOf = null;
      syncDashboardAsOf(null, { rangeType: 'ytd', targetMode: 'year' });
      await refreshDashboardRange(year);
    }
    window.selectDashboardYear = selectDashboardYear;

    function bindDashboardAsOfControl() {
      const control = document.getElementById('dataCutoffControl');
      if (!control || control.dataset.boundDashboardRange === 'true') return;
      control.dataset.boundDashboardRange = 'true';
      document.getElementById('dashboardRangeType')?.addEventListener('change', setRangeControlVisibility);
      document.getElementById('rangeYearSelect')?.addEventListener('change', event => {
        const year = event.target.value;
        ['dashboardRangeStart', 'dashboardRangeEnd'].forEach(id => {
          const input = document.getElementById(id);
          if (input?.value) input.value = `${year}${input.value.slice(4)}`;
        });
        const month = document.getElementById('dashboardRangeMonth');
        if (month?.value) month.value = `${year}${month.value.slice(4)}`;
      });
      document.getElementById('dashboardRangeApply')?.addEventListener('click', applyDashboardRange);
    }
    window.bindDashboardAsOfControl = bindDashboardAsOfControl;
    bindDashboardAsOfControl();

    // 检查API数据是否包含有效记录（非空）
    function hasValidApiData(apiPlatform) {
      if (!apiPlatform) return false;
      if (apiPlatform.rangeApplied && Array.isArray(apiPlatform.performance) && Array.isArray(apiPlatform.jingdai)) return true;
      const perf = apiPlatform.performance;
      const jd = apiPlatform.jingdai;
      const hasPerf = Array.isArray(perf) && perf.length > 0;
      const hasJd = Array.isArray(jd) && jd.length > 0;
      const hasHr = Array.isArray(apiPlatform.hr) && apiPlatform.hr.length > 0;
      const hasValue = Array.isArray(apiPlatform.value) && apiPlatform.value.length > 0;
      return hasPerf || hasJd || hasHr || hasValue;
    }

    // 将API数据转换为 platformMock 格式
    function convertApiToPlatformMock(apiPlatform, year) {
      const mock = { year: {}, quarter: {}, month: {} };
      ['qj', 'gm', 'zs'].forEach(type => {
        mock.year[type] = { 'OTO': [], '证保': [], '蚁桥': [], '经代': [] };
        for (let m = 0; m < 12; m++) {
          mock.year[type]['OTO'][m] = 0;
          mock.year[type]['证保'][m] = 0;
          mock.year[type]['蚁桥'][m] = 0;
          mock.year[type]['经代'][m] = 0;
        }
      });

      // 填充转型业务数据
      if (apiPlatform.performance) {
        apiPlatform.performance.forEach(r => {
          const m = r.month - 1;
          if (m >= 0 && m < 12) {
            if (mock.year.qj[r.channel]) mock.year.qj[r.channel][m] = r.qj_premium ?? null;
            if (mock.year.gm[r.channel]) mock.year.gm[r.channel][m] = r.gm_premium ?? null;
            if (mock.year.zs[r.channel]) mock.year.zs[r.channel][m] = r.zs_premium ?? null;
          }
        });
      }

      // 填充经代数据
      if (apiPlatform.jingdai) {
        apiPlatform.jingdai.forEach(r => {
          const m = r.month - 1;
          if (m >= 0 && m < 12) {
            mock.year.qj['经代'][m] = r.qj_premium ?? null;
            mock.year.gm['经代'][m] = r.gm_premium ?? null;
            mock.year.zs['经代'][m] = r.zs_premium ?? null;
          }
        });
      }

      // 构建机构级保费索引
      platformOrgPerfData[year] = {};
      if (apiPlatform.org_performance) {
        apiPlatform.org_performance.forEach(r => {
          const m = r.month - 1;
          if (m < 0 || m >= 12) return;
          const ch = r.channel;
          if (!ch) return;
          if (!platformOrgPerfData[year][ch]) {
            platformOrgPerfData[year][ch] = Array.from({ length: 12 }, () => ({ total: { qj: 0, gm: 0, zs: 0 }, orgs: {} }));
          }
          const entry = platformOrgPerfData[year][ch][m];
          const org = r.org || '未知';
          if (!entry.orgs[org]) entry.orgs[org] = { qj: 0, gm: 0, zs: 0 };
          ['qj', 'gm', 'zs'].forEach(t => {
            const col = t === 'qj' ? 'qj_premium' : t === 'gm' ? 'gm_premium' : 'zs_premium';
            const v = r[col] ?? null;
            entry.orgs[org][t] = entry.orgs[org][t] === null || v === null ? null : entry.orgs[org][t] + v;
            entry.total[t] = entry.total[t] === null || v === null ? null : entry.total[t] + v;
          });
        });
      }

      // 日期/记录覆盖决定可见月份；零业绩和负向冲正仍是有效数据。
      const channels = ['OTO', '证保', '蚁桥', '经代'];
      const coveredMonths = [...(apiPlatform.performance || []), ...(apiPlatform.jingdai || [])].map(row => Number(row.month));
      const bounds = apiPlatform.rangeApplied && apiPlatform.period?.startCutoff && apiPlatform.period?.endCutoff
        ? { startMonth: apiPlatform.period.startCutoff.month, endMonth: apiPlatform.period.endCutoff.month }
        : apiPlatform.rangeApplied ? platformRangeBounds(Number(year)) : null;
      const lastMonth = bounds?.endMonth || Math.max(0, ...coveredMonths);
      for (let m = 0; m < 12; m++) {
        if (m + 1 > lastMonth || (bounds && m + 1 < bounds.startMonth)) {
          channels.forEach(ch => {
            mock.year.qj[ch][m] = null;
            mock.year.gm[ch][m] = null;
            mock.year.zs[ch][m] = null;
          });
        }
      }

      // quarter 数据：直接使用该季度3个月的真实月度数据（不再伪造日累计）
      ['Q1', 'Q2', 'Q3', 'Q4'].forEach((q, qi) => {
        const qm = [qi * 3, qi * 3 + 1, qi * 3 + 2];
        mock.quarter[q] = { qj: {}, gm: {}, zs: {} };
        ['qj', 'gm', 'zs'].forEach(t => {
          mock.quarter[q][t] = {};
          channels.forEach(ch => {
            // 直接取该季度3个月的真实月度数据（null 保留表示未到月份）
            mock.quarter[q][t][ch] = qm.map(i => mock.year[t][ch][i]);
          });
        });
      });

      // month 数据：使用真实日数据生成日累计序列（如果日数据不存在则退化为单点）
      const dailyIndex = {};
      if (apiPlatform.daily_performance) {
        apiPlatform.daily_performance.forEach(r => {
          const monthKey = normalizeMonth(r.month);
          if (!monthKey) return;
          const key = `${monthKey}|${r.channel}`;
          if (!dailyIndex[key]) dailyIndex[key] = {};
          dailyIndex[key][r.day] = r;
        });
      }

      // 经代日累计来源必须清晰：daily_performance 已含经代时不再叠加 jingdai_daily。
      if (apiPlatform.jingdai_daily && !dailyRowsContainJingdai(apiPlatform.daily_performance || [])) {
        apiPlatform.jingdai_daily.forEach(r => {
          const monthKey = normalizeMonth(r.month);
          if (!monthKey) return;
          const key = `${monthKey}|经代`;
          if (!dailyIndex[key]) dailyIndex[key] = {};
          dailyIndex[key][r.day] = r;
        });
      }

      for (let mon = 1; mon <= 12; mon++) {
        mock.month[mon] = { qj: {}, gm: {}, zs: {} };
        ['qj', 'gm', 'zs'].forEach(t => {
          mock.month[mon][t] = {};
          channels.forEach(ch => {
            const yearVal = mock.year[t][ch][mon - 1];
            if (yearVal === null || yearVal === undefined) {
              mock.month[mon][t][ch] = [];
              return;
            }
            const key = `${mon}|${ch}`;
            const dailyData = dailyIndex[key];
            const dim = dailyDisplayEndDay(year, mon);
            if (dailyData) {
              const cum = [];
              let sum = 0;
              const col = t === 'qj' ? 'qj_premium' : t === 'gm' ? 'gm_premium' : 'zs_premium';
              for (let d = 1; d <= dim; d++) {
                const dr = dailyData[d];
                const val = dr ? (t === 'zs' ? dr[col] ?? null : dr[col] || 0) : 0;
                sum = sum === null || val === null ? null : sum + val;
                cum.push(sum === null ? null : Math.round(sum * 10) / 10);
              }
              mock.month[mon][t][ch] = cum;
            } else {
              mock.month[mon][t][ch] = [];
            }
          });
        });
      }

      return { [year]: mock };
    }

    function mergeProductRows(rows, mixedSources = false) {
      const merged = {};
      rows.forEach(row => {
        const sourcePrefix = mixedSources && row.source ? `${row.source}-` : '';
        const name = sourcePrefix + (row.name || '未分类');
        if (!merged[name]) merged[name] = { name, premium: 0, count: 0 };
        merged[name].premium += Number(row.premium ?? row.value ?? 0) || 0;
        merged[name].count += Number(row.count ?? 0) || 0;
      });
      const sorted = Object.values(merged).sort((a, b) => Math.abs(b.premium) - Math.abs(a.premium)).slice(0, 20);
      return {
        premium: sorted.filter(r => r.premium !== 0).map(r => ({ name: r.name, value: Math.round(r.premium * 100) / 100 })),
        count: sorted.filter(r => r.count !== 0).map(r => ({ name: r.name, value: Math.round(r.count) }))
      };
    }

    function productFallbackOrgs(year) {
      const groups = productFallbackData[String(year)] || {};
      return Object.keys(groups).filter(k => k.startsWith('jingdai:')).map(k => k.slice('jingdai:'.length));
    }

    function applyProductFallback(year) {
      if (!ALLOW_LOCAL_FALLBACK) {
        productData.premium = [];
        productData.count = [];
        renderProductJingdaiOrgs([]);
        if (typeof renderProductTopTable === 'function') renderProductTopTable([]);
        return false;
      }
      setDataSourceStatus('fallback', '开发环境：本地兜底数据');
      const groups = productFallbackData[String(year)] || {};
      const rows = [];
      const transformLines = Object.keys(productFilters.transformLines).filter(k => productFilters.transformLines[k]);
      const mixedSources = productFilters.transform && productFilters.jingdai;
      if (productFilters.transform) {
        transformLines.forEach(line => rows.push(...(groups[`transform:${line}`] || []).map(row => ({ ...row, source: '转型' }))));
      }
      const orgs = productFallbackOrgs(year);
      renderProductJingdaiOrgs(orgs);
      if (productFilters.jingdai) {
        const selectedOrgs = productFilters.orgsInitialized
          ? Object.keys(productFilters.jingdaiOrgs).filter(k => productFilters.jingdaiOrgs[k])
          : orgs;
        selectedOrgs.forEach(org => rows.push(...(groups[`jingdai:${org}`] || []).map(row => ({ ...row, source: '经代' }))));
      }
      const data = mergeProductRows(rows, mixedSources);
      productData.premium = data.premium;
      productData.count = mergeProductRows(rows.filter(row => row.source === '转型'), mixedSources).count;
      productData.countBasis = productFilters.transform ? 'policy' : 'unavailable';
      if (typeof renderProductTopTable === 'function') renderProductTopTable([]);
      return productData.premium.length > 0 || productData.count.length > 0;
    }

    function updateProductAppliedScope(product) {
      const scope = document.getElementById('productAppliedScope');
      if (!scope) return;
      if (!product) {
        scope.textContent = ALLOW_LOCAL_FALLBACK ? '服务读取失败 · 开发环境本地示例数据' : '读取失败：当前筛选无可用结果';
        return;
      }
      const sources = productFilters.transform && productFilters.jingdai ? '转型＋经代'
        : productFilters.transform ? '转型' : productFilters.jingdai ? '经代' : '未选择业务来源';
      const separateCountNote = typeof renderProductCountBasisNote === 'function' && document.getElementById('productCountBasisNote');
      const countNote = currentPieType === 'count' && product.countNote && !separateCountNote ? ` · ${product.countNote}` : '';
      const selectedMonths = productFilters.timeDim && productFilters.timeDim !== 'year' && typeof getProductSelectedMonths === 'function'
        ? getProductSelectedMonths() : [];
      const monthNote = selectedMonths.length ? ` · 另限${selectedMonths.join('、')}月（与顶部范围取交集）` : '';
      const totalNote = currentPieType === 'premium' && Number.isFinite(product.premiumTotal)
        ? ` · 保费合计${product.premiumTotal.toLocaleString('zh-CN', {minimumFractionDigits:2,maximumFractionDigits:2})}万元；${product.roundingNote || ''}` : '';
      scope.textContent = `已应用：${product.period?.label || `${product.year || selectedYear}年`} · ${sources}${monthNote}${countNote}${totalNote}`;
    }

    function updateProductDataFromApi() {
      const product = apiData.product;
      if (!product || !Array.isArray(product.premium)) {
        updateProductAppliedScope(null);
        return applyProductFallback(selectedYear || DEFAULT_DASHBOARD_YEAR);
      }
      renderProductJingdaiOrgs(product.jingdaiOrgs || []);
      productData.premium = product.premium;
      productData.premiumTotal = product.premiumTotal ?? null;
      productData.count = Array.isArray(product.count) ? product.count : [];
      productData.countBasis = product.countBasis || 'policy';
      productData.countNote = product.countNote || '';
      updateProductAppliedScope(product);
      if (typeof renderProductTopTable === 'function') renderProductTopTable(product.topProducts || []);
      return true;
    }

    let productRequestSequence = 0;
    async function fetchProductData(year) {
      const sequence = ++productRequestSequence;
      const scope = document.getElementById('productAppliedScope');
      if (scope) scope.textContent = '正在读取当前产品筛选…';
      try {
        const response = unwrapApiResponse(await fetchJson(buildProductQuery(year), { method: 'GET' }));
        if (sequence !== productRequestSequence) return false;
        apiData.product = response;
        return updateProductDataFromApi();
      } catch (e) {
        if (sequence !== productRequestSequence) return false;
        console.error('fetchProductData error:', e);
        if (scope) scope.textContent = ALLOW_LOCAL_FALLBACK ? '服务读取失败 · 开发环境本地示例数据' : '读取失败：当前筛选无可用结果';
        return applyProductFallback(year);
      }
    }

    function createCheckboxLabel(labelText, checked, datasetKey) {
      const label = document.createElement('label');
      label.className = 'check-label';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = checked !== false;
      input.dataset[datasetKey] = String(labelText || '');
      const span = document.createElement('span');
      span.textContent = String(labelText || '');
      label.appendChild(input);
      label.appendChild(document.createTextNode(' '));
      label.appendChild(span);
      return label;
    }

    function renderProductJingdaiOrgs(orgs) {
      const wrapper = document.getElementById('productJingdaiOrgChecks');
      if (!wrapper || !Array.isArray(orgs)) return;
      if (!productFilters.orgsInitialized) {
        orgs.forEach(org => { productFilters.jingdaiOrgs[org] = true; });
        productFilters.orgsInitialized = true;
      }
      wrapper.replaceChildren(...orgs.map(org => (
        createCheckboxLabel(org, productFilters.jingdaiOrgs[org] !== false, 'productJingdaiOrg')
      )));
    }

    async function refreshProductChart() {
      const sequence = productRequestSequence + 1;
      await fetchProductData(selectedYear || DEFAULT_DASHBOARD_YEAR);
      if (sequence !== productRequestSequence) return;
      productChart.setOption(getPieOption(currentPieType), true);
    }

    async function recalculateDashboard() {
      const btn = document.getElementById('recalcBtn');
      const original = btn ? btn.textContent : '';
      if (btn) {
        btn.textContent = '计算中...';
        btn.disabled = true;
      }
      try {
        const platformYear = selectedYear || DEFAULT_DASHBOARD_YEAR;
        clearDashboardApiCache();
        await fetchTargetData(platformYear);
        if (selectedTeamYear && selectedTeamYear !== platformYear) {
          await loadYearFromApi(selectedTeamYear, { updateKpi: false, updateProduct: false });
        }
        await loadYearFromApi(platformYear, { updateKpi: true, updateProduct: true });
        await refreshPlatformChart();
        productChart.setOption(getPieOption(currentPieType), true);
        teamChart.setOption(getTeamOption(), true);
        if (typeof refreshTeamEnhancedPanel === 'function') refreshTeamEnhancedPanel();
        updateCutoffLabel(platformYear);
        updateKPICards();
        if (btn) {
          btn.textContent = '已重算';
          setTimeout(() => { btn.textContent = original; }, 900);
        }
      } catch (e) {
        console.error('recalculateDashboard error:', e);
        if (btn) btn.textContent = '重算失败';
      } finally {
        if (btn) {
          setTimeout(() => {
            btn.disabled = false;
            if (btn.textContent === '重算失败') btn.textContent = original;
          }, 900);
        }
      }
    }

    // 将API数据转换为 teamMock 格式
    function convertApiToTeamMock(apiPlatform, year) {
      const mock = {
        headcount: { 'OTO': [], '证保': [], '蚁桥': [] },
        activeHeadcount: { 'OTO': [], '证保': [], '蚁桥': [] },
        premium: { 'OTO': [], '证保': [], '蚁桥': [] }
      };
      for (let m = 0; m < 12; m++) {
        ['OTO', '证保', '蚁桥'].forEach(ch => {
          mock.headcount[ch][m] = null;
          mock.activeHeadcount[ch][m] = null;
          mock.premium[ch][m] = null;
        });
      }

      // Build org-level data
      const orgData = {};
      ORG_LIST_TEAM.forEach(org => {
        orgData[org] = {
          headcount: { 'OTO': [], '证保': [], '蚁桥': [] },
          activeHeadcount: { 'OTO': [], '证保': [], '蚁桥': [] },
          premium: { 'OTO': [], '证保': [], '蚁桥': [] }
        };
        for (let m = 0; m < 12; m++) {
          ['OTO', '证保', '蚁桥'].forEach(ch => {
            orgData[org].headcount[ch][m] = null;
            orgData[org].activeHeadcount[ch][m] = null;
            orgData[org].premium[ch][m] = null;
          });
        }
      });

      if (apiPlatform.org_hr) {
        apiPlatform.org_hr.forEach(r => {
          const m = r.month - 1;
          const org = r.org;
          if (m >= 0 && m < 12 && orgData[org] && orgData[org].headcount[r.channel]) {
            orgData[org].headcount[r.channel][m] = Number.isFinite(r.start_headcount) && Number.isFinite(r.end_headcount)
              ? (r.start_headcount + r.end_headcount) / 2 : null;
            orgData[org].activeHeadcount[r.channel][m] = r.active_headcount;
          }
        });
      }

      if (apiPlatform.org_performance) {
        apiPlatform.org_performance.forEach(r => {
          const m = r.month - 1;
          const org = r.org;
          if (m >= 0 && m < 12 && orgData[org] && orgData[org].premium[r.channel]) {
            orgData[org].premium[r.channel][m] = r.qj_premium ?? null;
          }
        });
      }

      teamOrgData[year] = orgData;

      if (apiPlatform.hr) {
        apiPlatform.hr.forEach(r => {
          const m = r.month - 1;
          if (m >= 0 && m < 12 && mock.headcount[r.channel]) {
            mock.headcount[r.channel][m] = Number.isFinite(r.start_headcount) && Number.isFinite(r.end_headcount)
              ? (r.start_headcount + r.end_headcount) / 2 : null;
            mock.activeHeadcount[r.channel][m] = r.active_headcount;
          }
        });
      }

      if (apiPlatform.performance) {
        apiPlatform.performance.forEach(r => {
          const m = r.month - 1;
          if (m >= 0 && m < 12 && mock.premium[r.channel]) {
            mock.premium[r.channel][m] = r.qj_premium ?? null;
          }
        });
      }

      return { [year]: mock };
    }
