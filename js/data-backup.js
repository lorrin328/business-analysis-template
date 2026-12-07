(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const endpoint = '/api/data-backup';
  const controls = [$('backupRoot'), $('backupFolder'), $('backupButton')];
  let pollTimer;
  let session = 0;

  function setDisabled(disabled) {
    controls.forEach(control => { control.disabled = disabled; });
  }

  function report(title, message, state = '') {
    $('backupStatus').hidden = false;
    $('backupStatus').dataset.state = state;
    $('statusTitle').textContent = title;
    $('statusMessage').textContent = message;
    $('backupDetails').hidden = state !== 'success';
  }

  function showDirectory() {
    $('selectedDirectory').textContent = $('backupRoot').value;
  }

  function gate(message) {
    session += 1;
    clearTimeout(pollTimer);
    $('workspace').hidden = true;
    $('authGate').hidden = false;
    $('authMessage').textContent = message;
    $('password').value = '';
    $('backupRoot').replaceChildren();
    showDirectory();
    $('backupFolder').value = '';
    $('backupStatus').hidden = true;
    $('backupDetails').hidden = true;
    for (const id of ['statusTitle', 'statusMessage', 'resultPath', 'resultSize', 'resultTime', 'resultHash']) {
      $(id).textContent = '';
    }
    setDisabled(true);
  }

  window.showAuthGate = gate;

  async function request(path, options) {
    const response = await window.authFetch(window.apiUrl(path), options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(typeof payload.detail === 'string' ? payload.detail : '连接失败，请重试。');
      error.status = response.status;
      throw error;
    }
    return window.unwrapApiResponse(payload);
  }

  function renderJob(job) {
    setDisabled(job?.status === 'running' || !$('backupRoot').value);
    if (job?.status === 'running') {
      report('正在备份', '正在生成并校验 ZIP 文件，可以离开此页面。');
    } else if (job?.status === 'success') {
      report('备份已完成', '', 'success');
      $('resultPath').textContent = job.path;
      $('resultSize').textContent = new Intl.NumberFormat('zh-CN', {
        style: 'unit', unit: 'megabyte', maximumFractionDigits: 2
      }).format(job.sizeBytes / 1000 ** 2);
      $('resultTime').textContent = job.finishedAt.replace('T', ' ').replace('+08:00', '（北京时间）');
      $('resultHash').textContent = job.databaseSha256;
    } else if (job?.status === 'failed') {
      report('备份失败', job.message, 'failed');
    } else {
      $('backupStatus').hidden = true;
    }
  }

  async function refreshStatus(expectedSession) {
    try {
      const data = await request(endpoint);
      if (expectedSession !== session) return;
      const root = $('backupRoot');
      if (!root.options.length) {
        root.replaceChildren(...data.directories.map((directory, index) => (
          new Option(index ? directory : '默认备份目录', directory)
        )));
        showDirectory();
      }
      renderJob(data.job);
      if (data.job?.status === 'running') {
        pollTimer = setTimeout(() => refreshStatus(expectedSession), 2500);
      }
    } catch (error) {
      if (expectedSession !== session) return;
      if (error.status === 403) {
        gate('当前账号无管理员权限。');
        return;
      }
      report('暂时无法读取备份状态', '连接恢复后会自动更新。', 'failed');
      pollTimer = setTimeout(() => refreshStatus(expectedSession), 5000);
    }
  }

  function enter(user) {
    if (user?.role !== 'admin') {
      gate('当前账号无管理员权限。');
      return;
    }
    $('authGate').hidden = true;
    $('workspace').hidden = false;
    setDisabled(true);
    refreshStatus(++session);
  }

  $('loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    $('loginButton').disabled = true;
    $('authMessage').textContent = '正在验证管理员身份…';
    try {
      const { token, user } = await request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('username').value.trim(), password: $('password').value })
      });
      window.setAuthSession(token, user);
      enter(user);
    } catch (error) {
      $('authMessage').textContent = error.message;
    } finally {
      $('password').value = '';
      $('loginButton').disabled = false;
    }
  });

  $('backupRoot').addEventListener('change', showDirectory);

  $('backupForm').addEventListener('submit', async event => {
    event.preventDefault();
    const expectedSession = session;
    clearTimeout(pollTimer);
    setDisabled(true);
    report('正在提交备份', '');
    try {
      await request(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root: $('backupRoot').value, folder: $('backupFolder').value.trim() })
      });
      if (expectedSession === session) refreshStatus(expectedSession);
    } catch (error) {
      if (expectedSession !== session) return;
      if (error.status === 403) {
        gate('当前账号无管理员权限。');
      } else if (error.status === 400 || error.status === 422) {
        report('无法开始备份', error.message, 'failed');
        setDisabled(false);
      } else {
        refreshStatus(expectedSession);
      }
    }
  });

  if (window.getAuthToken()) {
    request('/api/auth/me').then(enter).catch(error => gate(error.message));
  }
})();
