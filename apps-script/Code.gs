const ZONE = 'Asia/Seoul';
const LOG_HEADERS = ['기록 ID', '저장 시각', '점검일', '설비코드', '설비명', '점검자', '결과', '점검 항목별 판정', '메모'];

/** Run once in the editor of the script bound to the inspection workbook. */
function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book || !book.getSheetByName('설비목록') || !book.getSheetByName('점검항목')) {
    throw new Error('설비목록과 점검항목이 있는 스프레드시트에서 실행하세요.');
  }
  const props = PropertiesService.getScriptProperties();
  props.setProperty('DB_ID', book.getId());
  const settings = book.getSheetByName('웹 설정') || book.insertSheet('웹 설정');
  if (!props.getProperty('ACCESS_HASH') || !settings.getRange('B2').getDisplayValue()) {
    const key = Utilities.getUuid();
    props.setProperty('ACCESS_HASH', digest_(key));
    settings.getRange('A1:B3').setValues([
      ['설정', '값'], ['작업자 접속 키', key],
      ['공유 안내', '접속 키는 점검 업무를 맡은 작업자에게만 전달하세요.']
    ]);
    settings.setFrozenRows(1);
    settings.setColumnWidth(1, 160);
    settings.setColumnWidth(2, 510);
    settings.getRange('A1:B1').setBackground('#173c38').setFontColor('#ffffff').setFontWeight('bold');
  }
  const log = book.getSheetByName('점검기록') || book.insertSheet('점검기록');
  if (!log.getLastRow()) {
    log.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS])
      .setBackground('#173c38').setFontColor('#ffffff').setFontWeight('bold');
    log.setFrozenRows(1);
    log.setColumnWidths(1, 9, 145);
    log.setColumnWidth(8, 450);
    log.setColumnWidth(9, 300);
    log.getRange('B2:C').setNumberFormat('@');
  }
}

function doGet() {
  return json_({ ok: true, service: 'equipment-inspections' });
}

function doPost(event) {
  try {
    if (!event.postData || event.postData.length > 18000) throw new Error('잘못된 요청입니다.');
    const request = JSON.parse(event.postData.contents);
    const props = PropertiesService.getScriptProperties();
    const dbId = props.getProperty('DB_ID');
    if (!dbId) throw new Error('관리자가 스프레드시트 연결을 완료해야 합니다.');
    const key = String(request.key || '').trim();
    if (!/^[a-f0-9-]{36}$/i.test(key) || digest_(key) !== props.getProperty('ACCESS_HASH')) {
      return json_({ ok: false, code: 'ACCESS', error: '접속 키를 확인해 주세요.' });
    }
    const book = SpreadsheetApp.openById(dbId);
    if (request.action === 'load') return json_({ ok: true, ...load_(book) });
    if (request.action === 'save') return json_({ ok: true, ...save_(book, request.record) });
    return json_({ ok: false, error: '지원하지 않는 요청입니다.' });
  } catch (error) {
    const message = error.name === 'InspectionError' ? error.message : '요청을 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.';
    if (error.name !== 'InspectionError') console.error(error.message);
    return json_({ ok: false, error: message });
  }
}

function rows_(book, name, width) {
  const sheet = book.getSheetByName(name);
  const count = sheet.getLastRow() - 1;
  return count > 0 ? sheet.getRange(2, 1, count, width).getDisplayValues() : [];
}

function catalog_(book) {
  const items = rows_(book, '점검항목', 3).filter(([type, name]) => type && name);
  const types = [...new Set(items.map(([type]) => type))].filter(type => type !== '공용')
    .sort((a, b) => b.length - a.length);
  return rows_(book, '설비목록', 6).filter(([id, name]) => id && name)
    .map(([id, name, line, cycle, owner, last]) => {
      const type = types.find(value => name.startsWith(value)) || (line === '공용' ? '공용' : '');
      const checklist = items.filter(([group]) => group === type).map(([, label, criterion]) => ({ label, criterion }));
      return { id, name, line, cycle, owner, last: dateText_(last), checklist };
    });
}

function dateText_(value) {
  const match = value.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!match) return '';
  return [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
}

function load_(book) {
  const equipment = catalog_(book);
  const lastById = new Map(equipment.map(item => [item.id, item.last]));
  const logs = rows_(book, '점검기록', 9);
  logs.forEach(([, , date, code]) => {
    if (lastById.has(code) && date > lastById.get(code)) lastById.set(code, date);
  });
  equipment.forEach(item => { item.last = lastById.get(item.id); });
  const history = logs.slice(-100).reverse().map(([, , date, code, name, inspector, result, details, note]) => ({
    date, code, name, inspector, result, details, note
  }));
  return { equipment, history };
}

function save_(book, record) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (!record || !/^[a-f0-9-]{36}$/i.test(record.id || '')) fail_('기록 ID가 올바르지 않습니다.');
    const log = book.getSheetByName('점검기록');
    const count = log.getLastRow() - 1;
    if (count > 0 && log.getRange(2, 1, count, 1).createTextFinder(record.id).matchEntireCell(true).findNext()) {
      return load_(book);
    }
    const item = catalog_(book).find(entry => entry.id === record.code);
    if (!item) fail_('설비를 다시 선택해 주세요.');
    const today = Utilities.formatDate(new Date(), ZONE, 'yyyy-MM-dd');
    const date = record.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) fail_('점검일을 확인해 주세요.');
    const parsed = new Date(date + 'T00:00:00Z');
    if (isNaN(parsed) || parsed.toISOString().slice(0, 10) !== date) fail_('점검일을 확인해 주세요.');
    const inspector = String(record.inspector || '').trim();
    const note = String(record.note || '').trim();
    if (!inspector || inspector.length > 50 || note.length > 1000) fail_('점검자 이름과 메모 길이를 확인해 주세요.');
    const statuses = ['정상', '이상'];
    const results = record.results;
    if (!Array.isArray(results) || results.length !== item.checklist.length ||
        !results.every((entry, i) => entry && entry.label === item.checklist[i].label &&
          entry.criterion === item.checklist[i].criterion && statuses.includes(entry.status))) {
      fail_('점검 항목이 변경되었거나 입력이 누락되었습니다. 화면을 새로고침해 주세요.');
    }
    const result = results.length ? (results.some(entry => entry.status === '이상') ? '이상' : '정상') : record.result;
    if (!statuses.includes(result) || ((result === '이상' || !results.length) && !note)) {
      fail_('종합 판정과 점검 내용 또는 이상 조치 메모를 입력해 주세요.');
    }
    log.appendRow([record.id, Utilities.formatDate(new Date(), ZONE, 'yyyy-MM-dd HH:mm:ss'),
      date, cellText_(item.id), cellText_(item.name), cellText_(inspector), result,
      cellText_(results.map(entry => `${entry.label} (${entry.criterion}): ${entry.status}`).join('\n')), cellText_(note)]);
    SpreadsheetApp.flush();
    return load_(book);
  } finally {
    lock.releaseLock();
  }
}

function digest_(value) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value));
}

function cellText_(value) {
  return /^[\s\uFEFF]*[=+\-@']/.test(value) ? "'" + value : value;
}

function fail_(message) {
  const error = new Error(message);
  error.name = 'InspectionError';
  throw error;
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
