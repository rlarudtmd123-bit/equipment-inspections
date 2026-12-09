const $ = id => document.getElementById(id);
const apiUrl = window.INSPECTION_API_URL;
const storageKey = 'equipment-inspections-session';
const refreshButton = $('refresh');
let accessKey = '';
let authenticating = false;
let pendingSave = null;
let equipment = [];
let history = [];
let selected = new URL(location.href).searchParams.get('equipment') || '';
let qrLink = '';
let recordId = '';

const dateParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
});
function today() {
  const parts = Object.fromEntries(dateParts.formatToParts(new Date()).map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join('-');
}
$('today').textContent = today();
$('today').dateTime = today();

function node(tag, content, className = '') {
  const el = document.createElement(tag);
  el.textContent = content;
  el.className = className;
  return el;
}

function message(id, text = '', error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

async function request(action, key, record) {
  if (!apiUrl) throw new Error('스프레드시트 연결을 준비 중입니다.');
  let response;
  try {
    response = await fetch(apiUrl, {
      method: 'POST', credentials: 'omit', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ action, key, record }),
      signal: AbortSignal.timeout(25000)
    });
  } catch {
    throw new Error('스프레드시트에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error('스프레드시트 서버 응답을 확인할 수 없습니다.');
  if (!result.ok) throw Object.assign(new Error(result.error), { code: result.code });
  return result;
}

function remember(key) {
  try {
    if (key) sessionStorage.setItem(storageKey, key);
    else sessionStorage.removeItem(storageKey);
  } catch { /* Session storage is optional. */ }
}

async function unlock(key) {
  if (authenticating) return;
  authenticating = true;
  const button = $('login').querySelector('button');
  button.disabled = true;
  message('login-status', '설비를 불러오는 중입니다.');
  try {
    const data = await request('load', key);
    accessKey = key;
    remember(key);
    $('key').value = '';
    $('gate').hidden = true;
    $('workspace').hidden = false;
    $('logout').hidden = false;
    message('login-status');
    apply(data);
    if (selected && equipment.some(item => item.id === selected)) $('selected-name').scrollIntoView({block:'nearest'});
  } catch (error) {
    remember('');
    message('login-status', error.message, true);
  } finally {
    authenticating = false;
    button.disabled = false;
  }
}

function lock() {
  if (pendingSave) return;
  accessKey = '';
  remember('');
  equipment = [];
  history = [];
  $('workspace').hidden = true;
  $('logout').hidden = true;
  $('gate').hidden = false;
  $('equipment').replaceChildren();
  $('history-list').replaceChildren();
  renderDetail();
  if ($('qr-dialog').open) $('qr-dialog').close();
  $('qr-image').removeAttribute('src');
  $('qr-name').textContent = '';
  qrLink = '';
  $('key').focus();
}

$('login').addEventListener('submit', event => {
  event.preventDefault();
  unlock($('key').value.trim());
});
$('logout').addEventListener('click', lock);

function requiresInspection(item) {
  if (!item.last) return true;
  const deadline = new Date(item.last + 'T00:00:00Z');
  if (item.cycle === '매일') deadline.setUTCDate(deadline.getUTCDate() + 1);
  else if (item.cycle === '주 1회') deadline.setUTCDate(deadline.getUTCDate() + 7);
  else if (item.cycle === '월 1회') {
    const originalDay = deadline.getUTCDate();
    deadline.setUTCDate(1);
    deadline.setUTCMonth(deadline.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(deadline.getUTCFullYear(), deadline.getUTCMonth() + 1, 0)).getUTCDate();
    deadline.setUTCDate(Math.min(originalDay, lastDay));
  } else return false;
  return deadline.toISOString().slice(0, 10) <= today();
}

function apply(data, keepForm = false) {
  const previous = equipment.find(item => item.id === selected);
  equipment = data.equipment;
  history = data.history;
  const filter = $('line').value;
  $('line').replaceChildren(new Option('전체 라인', ''));
  new Set(equipment.map(item => item.line).filter(Boolean)).forEach(line => $('line').add(new Option(line, line)));
  if ([...$('line').options].some(option => option.value === filter)) $('line').value = filter;
  $('total').textContent = equipment.length;
  $('today-count').textContent = equipment.filter(item => item.last === today()).length;
  $('due-count').textContent = equipment.filter(requiresInspection).length;
  if (!selected && equipment.length) selected = equipment[0].id;
  renderList();
  const current = equipment.find(item => item.id === selected);
  if (keepForm && previous && current && JSON.stringify(previous.checklist) === JSON.stringify(current.checklist)) {
    $('selected-last').textContent = current.last || '기록 없음';
    $('selected-name').textContent = current.name;
    $('selected-line').textContent = current.line || '미지정';
    $('selected-cycle').textContent = current.cycle || '미지정';
    $('selected-owner').textContent = current.owner || '미지정';
  } else renderDetail();
  renderHistory();
}

function selectEquipment(id) {
  if (pendingSave || id === selected) return;
  selected = id;
  const url = new URL(location.href);
  url.searchParams.set('equipment', id);
  window.history.replaceState(null, '', url);
  renderList();
  renderDetail();
  renderHistory();
  if (matchMedia('(max-width:730px)').matches) $('selected-name').scrollIntoView({block:'start'});
}

function renderList() {
  const list = $('equipment');
  const query = $('search').value.trim().toLowerCase();
  const line = $('line').value;
  const visible = equipment.filter(item => (!line || item.line === line) &&
    (item.id.toLowerCase().includes(query) || item.name.toLowerCase().includes(query)));
  $('shown').textContent = visible.length + '대';
  list.replaceChildren();
  visible.forEach(item => {
    const button = node('button', '', 'equip');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(item.id === selected));
    const name = node('span', '');
    name.append(node('strong', item.name), node('small', item.id + ' · ' + item.line));
    button.append(name);
    if (requiresInspection(item)) button.append(node('span', '점검 필요', 'badge due'));
    button.addEventListener('click', () => selectEquipment(item.id));
    list.append(button);
  });
  if (!visible.length) list.append(node('p', '조건에 맞는 설비가 없습니다.', 'muted'));
}
$('search').addEventListener('input', renderList);
$('line').addEventListener('change', renderList);

function criterion(label, standard, index) {
  const row = node('fieldset', '', 'check');
  row.append(node('legend', label));
  const options = node('div', '', 'check-options');
  for (const status of ['정상', '이상']) {
    const wrapper = node('label', '');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'check-' + index;
    input.value = status;
    input.required = true;
    wrapper.append(input, node('span', status));
    options.append(wrapper);
  }
  row.append(node('span', standard, 'muted'), options);
  return row;
}

function renderDetail() {
  const item = equipment.find(entry => entry.id === selected);
  $('detail-content').hidden = !item;
  $('qr-button').hidden = !item;
  $('selected-name').textContent = item?.name || '설비를 선택하세요';
  $('selected-code').textContent = item?.id || '';
  message('missing-equipment', selected && !item && accessKey ? '이 링크의 설비를 찾을 수 없습니다. 목록에서 설비를 선택해 주세요.' : '', true);
  $('checklist').replaceChildren();
  $('inspection').reset();
  message('save-status');
  if (!item) return;
  recordId = crypto.randomUUID();
  $('selected-line').textContent = item.line || '미지정';
  $('selected-cycle').textContent = item.cycle || '미지정';
  $('selected-owner').textContent = item.owner || '미지정';
  $('selected-last').textContent = item.last || '기록 없음';
  $('date').max = today();
  $('date').value = today();
  if (!item.checklist.length) {
    $('checklist').append(criterion('종합 판정', '등록된 항목이 없습니다. 실제 점검 내용을 메모에 입력하세요.', 'overall'));
  } else {
    item.checklist.forEach((entry, i) => $('checklist').append(criterion(entry.label, entry.criterion, i)));
  }
  updateNoteRequirement();
}

function updateNoteRequirement() {
  const item = equipment.find(entry => entry.id === selected);
  const abnormal = Boolean($('checklist').querySelector('input[value="이상"]:checked'));
  const required = Boolean(item && (!item.checklist.length || abnormal));
  $('note').required = required;
  $('note-label').textContent = abnormal ? '이상 내용 및 조치 메모 (필수)' : required ? '실제 점검 내용 (필수)' : '메모 (선택)';
}
$('checklist').addEventListener('change', updateNoteRequirement);

function renderHistory() {
  const item = equipment.find(entry => entry.id === selected);
  const logs = history.filter(entry => !item || entry.code === item.id);
  const list = $('history-list');
  $('history-sub').textContent = (item ? item.name + ' · ' : '') + '전체 최근 100건 중 ' + logs.length + '건';
  list.replaceChildren();
  logs.forEach(entry => {
    const row = node('details', '');
    const title = node('summary', entry.date + ' · ' + entry.name + ' · ' + entry.inspector);
    title.append(node('span', entry.result, 'badge' + (entry.result === '이상' ? ' issue' : '')));
    row.append(title, node('p', [entry.details, entry.note].filter(Boolean).join('\n') || '추가 메모 없음', 'muted'));
    list.append(row);
  });
  if (!logs.length) list.append(node('p', '저장된 점검 기록이 없습니다.', 'muted'));
}

refreshButton.addEventListener('click', async () => {
  const key = accessKey;
  if (!key || pendingSave) return;
  refreshButton.disabled = true;
  $('save').disabled = true;
  message('refresh-status', '불러오는 중입니다.');
  try {
    const data = await request('load', key);
    if (key !== accessKey) return;
    apply(data, true);
    message('refresh-status', '최신 기록을 불러왔습니다.');
  } catch (error) {
    if (error.code === 'ACCESS') lock();
    message('refresh-status', error.message, true);
  } finally {
    refreshButton.disabled = false;
    $('save').disabled = false;
  }
});

$('inspection').addEventListener('submit', async event => {
  event.preventDefault();
  if (pendingSave || refreshButton.disabled) return;
  const item = equipment.find(entry => entry.id === selected);
  if (!item) return;
  const form = new FormData(event.currentTarget);
  const record = {
    id: recordId, code: item.id, date: $('date').value, inspector: $('inspector').value.trim(),
    note: $('note').value.trim(), result: form.get('check-overall'),
    results: item.checklist.map((entry, i) => ({ ...entry, status: form.get('check-' + i) }))
  };
  if (!record.inspector || ($('note').required && !record.note)) {
    message('save-status', '점검자 이름과 필수 메모를 입력해 주세요.', true);
    return;
  }
  pendingSave = request('save', accessKey, record);
  for (const control of [...$('inspection').elements, $('logout'), refreshButton]) control.disabled = true;
  message('save-status', '스프레드시트에 저장하는 중입니다.');
  let data;
  let failure;
  try {
    data = await pendingSave;
  } catch (error) {
    failure = error;
  } finally {
    pendingSave = null;
    for (const control of [...$('inspection').elements, $('logout'), refreshButton]) control.disabled = false;
  }
  if (failure?.code === 'ACCESS') {
    lock();
    message('login-status', failure.message, true);
  } else if (failure) {
    message('save-status', failure.message, true);
  } else {
    apply(data);
    $('inspector').value = record.inspector;
    message('save-status', '점검 기록을 저장했습니다.');
  }
});

$('qr-button').addEventListener('click', () => {
  const item = equipment.find(entry => entry.id === selected);
  if (!item) return;
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('equipment', item.id);
  qrLink = url.href;
  const qr = qrcode(0, 'M');
  qr.addData(qrLink, 'Byte');
  qr.make();
  $('qr-image').src = qr.createDataURL(6, 24);
  $('qr-name').textContent = item.name + ' · ' + item.id;
  message('qr-status');
  $('qr-dialog').showModal();
});
$('qr-close').addEventListener('click', () => $('qr-dialog').close());
$('print-qr').addEventListener('click', () => window.print());
$('copy-link').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(qrLink);
    message('qr-status', '설비 링크를 복사했습니다.');
  } catch {
    message('qr-status', qrLink);
  }
});

if (!apiUrl) {
  $('gate-hint').textContent = '스프레드시트 연결을 준비 중입니다. 연결이 완료되면 접속할 수 있습니다.';
  $('login').hidden = true;
} else {
  let saved = '';
  try { saved = sessionStorage.getItem(storageKey); } catch { /* Session storage is optional. */ }
  if (saved) unlock(saved);
}
