const dbConfig = require('../config/database');
const moment = require('moment');

const FAIL_REASONS = {
  MEMBER_NOT_FOUND: '会员不存在',
  MEMBER_BLACKLISTED: '会员已加入黑名单',
  CARD_EXPIRED: '会员卡已过期',
  CARD_NOT_ACTIVE: '会员卡未激活',
  INSUFFICIENT_TIMES: '剩余次数不足',
  STORE_NOT_ALLOWED: '无权访问该门店',
  TIME_RESTRICTED: '当前时段不允许入场',
  COMPANION_LIMIT_EXCEEDED: '同行人数超出限制',
  EXPERIENCE_CARD_INVALID: '体验卡无效',
  EXPERIENCE_CARD_USED: '体验卡已使用',
  EXPERIENCE_CARD_EXPIRED: '体验卡已过期',
  PT_NOT_SCHEDULED: '当前时间无预约课程',
  PT_INSUFFICIENT: '私教课剩余次数不足',
  GC_NOT_REGISTERED: '未预约该团课',
  GC_CAPACITY_FULL: '团课已满员',
  TEMP_RELEASE_EXPIRED: '临时放行已过期',
  TEMP_RELEASE_USED: '临时放行已使用',
  INVALID_CREDENTIAL: '无效凭证',
  UNKNOWN_ERROR: '系统错误'
};

async function getStoreByCode(storeCode) {
  return await dbConfig.get('SELECT * FROM stores WHERE store_code = ? AND status = 1', [storeCode]);
}

async function getMemberByIdentifier(identifier) {
  return await dbConfig.get(`
    SELECT * FROM members 
    WHERE member_no = ? OR phone = ?
    LIMIT 1
  `, [identifier, identifier]);
}

function checkBlacklist(member) {
  if (member.is_blacklisted === 1) {
    return {
      passed: false,
      reason: FAIL_REASONS.MEMBER_BLACKLISTED,
      detail: member.blacklist_reason,
      rule: { type: 'blacklist', is_blacklisted: true, reason: member.blacklist_reason }
    };
  }
  return { passed: true, rule: { type: 'blacklist', is_blacklisted: false } };
}

function checkValidityPeriod(member) {
  const now = moment();
  const start = moment(member.valid_start);
  const end = moment(member.valid_end);
  
  if (now.isBefore(start, 'day')) {
    return {
      passed: false,
      reason: FAIL_REASONS.CARD_NOT_ACTIVE,
      detail: `会员卡有效期从 ${member.valid_start} 开始`,
      rule: { type: 'validity_period', valid_start: member.valid_start, valid_end: member.valid_end, status: 'not_active' }
    };
  }
  
  if (now.isAfter(end, 'day')) {
    return {
      passed: false,
      reason: FAIL_REASONS.CARD_EXPIRED,
      detail: `会员卡已于 ${member.valid_end} 过期`,
      rule: { type: 'validity_period', valid_start: member.valid_start, valid_end: member.valid_end, status: 'expired' }
    };
  }
  
  return { passed: true, rule: { type: 'validity_period', valid_start: member.valid_start, valid_end: member.valid_end, status: 'valid' } };
}

function checkRemainingTimes(member, requiredTimes = 1) {
  const remaining = parseInt(member.remaining_times) || 0;
  if (remaining < requiredTimes) {
    return {
      passed: false,
      reason: FAIL_REASONS.INSUFFICIENT_TIMES,
      detail: `剩余次数: ${remaining}, 需要: ${requiredTimes}`,
      rule: { type: 'remaining_times', remaining, required: requiredTimes, sufficient: false }
    };
  }
  return { passed: true, rule: { type: 'remaining_times', remaining, required: requiredTimes, sufficient: true } };
}

function checkStorePermission(member, storeCode) {
  let allowedStores = [];
  try {
    allowedStores = JSON.parse(member.allowed_stores || '[]');
  } catch (e) {
    allowedStores = [];
  }
  
  if (allowedStores.length > 0 && !allowedStores.includes(storeCode)) {
    return {
      passed: false,
      reason: FAIL_REASONS.STORE_NOT_ALLOWED,
      detail: `允许门店: ${allowedStores.join(', ')}`,
      rule: { type: 'store_permission', allowed_stores: allowedStores, current_store: storeCode, allowed: false }
    };
  }
  
  return { passed: true, rule: { type: 'store_permission', allowed_stores: allowedStores, current_store: storeCode, allowed: true } };
}

function checkTimeRestrictions(member) {
  let restrictions = [];
  try {
    restrictions = JSON.parse(member.time_restrictions || '[]');
  } catch (e) {
    restrictions = [];
  }
  
  if (restrictions.length === 0) {
    return { passed: true, rule: { type: 'time_restriction', restrictions: [], allowed: true, reason: '无时段限制' } };
  }
  
  const now = moment();
  const currentDay = now.day();
  const currentTime = now.format('HH:mm');
  
  const matchedRule = restrictions.find(rule => {
    if (!rule.days.includes(currentDay)) return false;
    return currentTime >= rule.start && currentTime <= rule.end;
  });
  
  if (!matchedRule) {
    return {
      passed: false,
      reason: FAIL_REASONS.TIME_RESTRICTED,
      detail: `当前时段不允许入场`,
      rule: { type: 'time_restriction', restrictions, current_day: currentDay, current_time: currentTime, allowed: false }
    };
  }
  
  return { passed: true, rule: { type: 'time_restriction', matched_rule: matchedRule, current_day: currentDay, current_time: currentTime, allowed: true } };
}

function checkCompanionLimit(member, companionCount) {
  if (companionCount > member.max_companions) {
    return {
      passed: false,
      reason: FAIL_REASONS.COMPANION_LIMIT_EXCEEDED,
      detail: `最多允许 ${member.max_companions} 人同行`,
      rule: { type: 'companion_limit', max: member.max_companions }
    };
  }
  return { passed: true, rule: { type: 'companion_limit', allowed: true } };
}

function checkDevicePermission(member, deviceType) {
  if (!deviceType) {
    return { passed: true, rule: { type: 'device_check', skipped: true, reason: '未指定设备类型' } };
  }
  
  let deviceRestrictions = [];
  try {
    deviceRestrictions = JSON.parse(member.device_restrictions || '[]');
  } catch (e) {
    deviceRestrictions = [];
  }
  
  if (deviceRestrictions.length === 0) {
    return { passed: true, rule: { type: 'device_check', allowed: true, reason: '无设备限制' } };
  }
  
  const matchedRule = deviceRestrictions.find(r => r.device === deviceType);
  
  if (!matchedRule) {
    return { passed: true, rule: { type: 'device_check', allowed: true, reason: '未配置该设备规则' } };
  }
  
  if (!matchedRule.allowed) {
    return {
      passed: false,
      reason: matchedRule.reason || `设备类型 ${deviceType} 不允许入场`,
      detail: matchedRule.reason || `该卡种不支持通过 ${deviceType} 核验`,
      rule: matchedRule
    };
  }
  
  return { passed: true, rule: matchedRule };
}

async function deductTimes(memberId, times = 1) {
  const member = await dbConfig.get('SELECT remaining_times FROM members WHERE id = ?', [memberId]);
  if (!member) return false;
  
  const remaining = parseInt(member.remaining_times) || 0;
  if (remaining < times) return false;
  
  const result = await dbConfig.run(`
    UPDATE members 
    SET remaining_times = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [remaining - times, memberId]);
  
  return result.changes > 0;
}

async function logVerification(storeId, memberId, memberNo, type, result, failReason, extraData = {}, isTempRelease = false, releaseReason = '', operator = '', deviceType = null, matchedRule = null, isDuplicate = false, deductedTimes = 0, failCode = null) {
  await dbConfig.run(`
    INSERT INTO verification_logs 
    (store_id, member_id, member_no, verification_type, result, fail_reason, fail_code,
     is_temporary_release, release_reason, operator, device_type, matched_rule, is_duplicate, deducted_times, extra_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [storeId, memberId, memberNo, type, result ? 1 : 0, failReason, failCode,
     isTempRelease ? 1 : 0, releaseReason, operator, deviceType, matchedRule ? JSON.stringify(matchedRule) : null, 
     isDuplicate ? 1 : 0, deductedTimes, JSON.stringify(extraData)]);
}

async function verifyMemberEntry(memberNo, storeCode, companionCount = 0, credentialType = 'member_no', deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return {
      success: false,
      code: 'INVALID_STORE',
      message: '门店不存在',
      data: null
    };
  }
  
  let member;
  if (credentialType === 'member_no' || credentialType === 'phone') {
    member = await getMemberByIdentifier(memberNo);
  }
  
  if (!member) {
    await logVerification(store.id, null, memberNo, 'entry', false, FAIL_REASONS.MEMBER_NOT_FOUND, { credentialType }, 
      false, '', '', deviceType, { type: 'member_not_found' }, false, 0, 'MEMBER_NOT_FOUND');
    return {
      success: false,
      code: 'MEMBER_NOT_FOUND',
      message: FAIL_REASONS.MEMBER_NOT_FOUND,
      data: {
        store: { code: store.store_code, name: store.store_name },
        matched_rules: [{ type: 'member_not_found' }],
        device_type: deviceType
      }
    };
  }
  
  if (member.status !== 1) {
    await logVerification(store.id, member.id, member.member_no, 'entry', false, '会员卡已停用', { credentialType },
      false, '', '', deviceType, { type: 'member_disabled' }, false, 0, 'MEMBER_DISABLED');
    return {
      success: false,
      code: 'MEMBER_DISABLED',
      message: '会员卡已停用',
      data: {
        member: { member_no: member.member_no, name: member.name },
        store: { code: store.store_code, name: store.store_name },
        matched_rules: [{ type: 'member_disabled' }],
        device_type: deviceType
      }
    };
  }
  
  const matchedRules = [];
  
  const deviceCheck = checkDevicePermission(member, deviceType);
  matchedRules.push(deviceCheck.rule);
  if (!deviceCheck.passed) {
    await logVerification(store.id, member.id, member.member_no, 'entry', false, deviceCheck.reason, 
      { credentialType, companionCount, detail: deviceCheck.detail }, false, '', '', deviceType, deviceCheck.rule, false, 0, 'DEVICE_NOT_ALLOWED');
    return {
      success: false,
      code: 'DEVICE_NOT_ALLOWED',
      message: deviceCheck.reason,
      data: {
        member: { member_no: member.member_no, name: member.name, card_type: member.card_type },
        store: { code: store.store_code, name: store.store_name },
        fail_detail: deviceCheck.detail,
        matched_rules: matchedRules,
        device_type: deviceType
      }
    };
  }
  
  const checks = [
    { name: 'blacklist', check: checkBlacklist(member) },
    { name: 'validity', check: checkValidityPeriod(member) },
    { name: 'remaining', check: checkRemainingTimes(member, 1) },
    { name: 'store', check: checkStorePermission(member, storeCode) },
    { name: 'time', check: checkTimeRestrictions(member) },
    { name: 'companion', check: checkCompanionLimit(member, companionCount) }
  ];
  
  for (const { name, check } of checks) {
    matchedRules.push(check.rule);
    if (!check.passed) {
      const failCode = name === 'blacklist' ? 'MEMBER_BLACKLISTED' :
                       name === 'validity' ? (check.rule.status === 'expired' ? 'CARD_EXPIRED' : 'CARD_NOT_ACTIVE') :
                       name === 'remaining' ? 'INSUFFICIENT_TIMES' :
                       name === 'store' ? 'STORE_NOT_ALLOWED' :
                       name === 'time' ? 'TIME_RESTRICTED' :
                       'COMPANION_LIMIT_EXCEEDED';
      
      await logVerification(store.id, member.id, member.member_no, 'entry', false, check.reason, 
        { credentialType, companionCount, detail: check.detail }, false, '', '', deviceType, check.rule, false, 0, failCode);
      return {
        success: false,
        code: failCode,
        message: check.reason,
        data: {
          member: { member_no: member.member_no, name: member.name, card_type: member.card_type, remaining_times: member.remaining_times },
          store: { code: store.store_code, name: store.store_name },
          fail_detail: check.detail,
          matched_rules: matchedRules,
          device_type: deviceType
        }
      };
    }
  }
  
  const deductSuccess = await deductTimes(member.id, 1);
  if (!deductSuccess) {
    await logVerification(store.id, member.id, member.member_no, 'entry', false, FAIL_REASONS.INSUFFICIENT_TIMES, { credentialType },
      false, '', '', deviceType, { type: 'deduct_failed' }, false, 0, 'INSUFFICIENT_TIMES');
    return {
      success: false,
      code: 'INSUFFICIENT_TIMES',
      message: FAIL_REASONS.INSUFFICIENT_TIMES,
      data: {
        member: { member_no: member.member_no, name: member.name },
        store: { code: store.store_code, name: store.store_name },
        matched_rules: [...matchedRules, { type: 'deduct_failed' }],
        device_type: deviceType
      }
    };
  }
  
  const updatedMember = await dbConfig.get('SELECT * FROM members WHERE id = ?', [member.id]);
  
  await logVerification(store.id, member.id, member.member_no, 'entry', true, null, 
    { credentialType, companionCount, before_times: member.remaining_times, after_times: updatedMember.remaining_times },
    false, '', '', deviceType, { type: 'entry_approved', deducted: 1 }, false, 1, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '核验通过，允许入场',
    data: {
      member: {
        member_no: updatedMember.member_no,
        name: updatedMember.name,
        card_type: updatedMember.card_type,
        remaining_times: updatedMember.remaining_times,
        total_times: updatedMember.total_times,
        valid_end: updatedMember.valid_end,
        max_companions: updatedMember.max_companions
      },
      store: { code: store.store_code, name: store.store_name },
      entry_time: moment().format('YYYY-MM-DD HH:mm:ss'),
      companion_count: companionCount,
      deducted_times: 1,
      next_action: '入场',
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function verifyExperienceCard(cardNo, storeCode, deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    await logVerification(null, null, cardNo, 'experience', false, '门店不存在', {}, false, '', '', deviceType, { type: 'invalid_store' }, false, 0, 'INVALID_STORE');
    return { success: false, code: 'INVALID_STORE', message: '门店不存在', data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] } };
  }
  
  const matchedRules = [];
  
  const card = await dbConfig.get('SELECT * FROM experience_cards WHERE card_no = ?', [cardNo]);
  
  if (!card) {
    await logVerification(store.id, null, cardNo, 'experience', false, FAIL_REASONS.EXPERIENCE_CARD_INVALID, {}, false, '', '', deviceType, { type: 'card_invalid' }, false, 0, 'EXPERIENCE_CARD_INVALID');
    return { 
      success: false, 
      code: 'EXPERIENCE_CARD_INVALID', 
      message: FAIL_REASONS.EXPERIENCE_CARD_INVALID,
      data: { device_type: deviceType, matched_rules: [...matchedRules, { type: 'card_invalid' }] } 
    };
  }
  
  if (card.used === 1) {
    await logVerification(store.id, card.member_id, cardNo, 'experience', false, FAIL_REASONS.EXPERIENCE_CARD_USED, { used_at: card.used_at }, false, '', '', deviceType, { type: 'card_used' }, false, 0, 'EXPERIENCE_CARD_USED');
    return { 
      success: false, 
      code: 'EXPERIENCE_CARD_USED', 
      message: FAIL_REASONS.EXPERIENCE_CARD_USED,
      data: { device_type: deviceType, matched_rules: [...matchedRules, { type: 'card_used' }] } 
    };
  }
  
  const now = moment();
  if (now.isBefore(moment(card.valid_start), 'day') || now.isAfter(moment(card.valid_end), 'day')) {
    await logVerification(store.id, card.member_id, cardNo, 'experience', false, FAIL_REASONS.EXPERIENCE_CARD_EXPIRED, { valid_start: card.valid_start, valid_end: card.valid_end }, false, '', '', deviceType, { type: 'card_expired', valid_start: card.valid_start, valid_end: card.valid_end }, false, 0, 'EXPERIENCE_CARD_EXPIRED');
    return { 
      success: false, 
      code: 'EXPERIENCE_CARD_EXPIRED', 
      message: FAIL_REASONS.EXPERIENCE_CARD_EXPIRED,
      data: { 
        valid_start: card.valid_start, 
        valid_end: card.valid_end,
        device_type: deviceType,
        matched_rules: [...matchedRules, { type: 'card_expired' }]
      }
    };
  }
  
  if (card.store_id && card.store_id !== store.id) {
    await logVerification(store.id, card.member_id, cardNo, 'experience', false, FAIL_REASONS.STORE_NOT_ALLOWED, { card_store: card.store_id, current_store: store.id }, false, '', '', deviceType, { type: 'store_not_allowed', card_store: card.store_id, current_store: store.id }, false, 0, 'STORE_NOT_ALLOWED');
    return { 
      success: false, 
      code: 'STORE_NOT_ALLOWED', 
      message: FAIL_REASONS.STORE_NOT_ALLOWED,
      data: { device_type: deviceType, matched_rules: [...matchedRules, { type: 'store_not_allowed' }] } 
    };
  }
  
  await dbConfig.run(`
    UPDATE experience_cards 
    SET used = 1, used_at = CURRENT_TIMESTAMP, used_store_id = ?
    WHERE id = ?
  `, [store.id, card.id]);
  
  await logVerification(store.id, card.member_id, cardNo, 'experience', true, null, { card_id: card.id }, false, '', '', deviceType, { type: 'card_verified', card_id: card.id }, false, 1, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '体验卡核销成功',
    data: {
      card_no: card.card_no,
      duration_days: card.duration_days,
      store: { code: store.store_code, name: store.store_name },
      used_at: moment().format('YYYY-MM-DD HH:mm:ss'),
      next_action: '入场体验',
      deducted_times: 1,
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function verifyPersonalTraining(memberNo, storeCode, ptId = null, deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    await logVerification(null, null, memberNo, 'pt', false, '门店不存在', {}, false, '', '', deviceType, { type: 'invalid_store' }, false, 0, 'INVALID_STORE');
    return { success: false, code: 'INVALID_STORE', message: '门店不存在', data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] } };
  }
  
  const member = await getMemberByIdentifier(memberNo);
  if (!member) {
    await logVerification(store.id, null, memberNo, 'pt', false, FAIL_REASONS.MEMBER_NOT_FOUND, {}, false, '', '', deviceType, { type: 'member_not_found' }, false, 0, 'MEMBER_NOT_FOUND');
    return { success: false, code: 'MEMBER_NOT_FOUND', message: FAIL_REASONS.MEMBER_NOT_FOUND, data: { device_type: deviceType, matched_rules: [{ type: 'member_not_found' }] } };
  }
  
  const matchedRules = [];
  
  const deviceCheck = checkDevicePermission(member, deviceType);
  matchedRules.push(deviceCheck.rule);
  if (!deviceCheck.passed) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, deviceCheck.reason, {}, false, '', '', deviceType, deviceCheck.rule, false, 0, 'DEVICE_NOT_ALLOWED');
    return { 
      success: false, 
      code: 'DEVICE_NOT_ALLOWED', 
      message: deviceCheck.reason, 
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: matchedRules 
      } 
    };
  }
  
  const blacklistCheck = checkBlacklist(member);
  matchedRules.push(blacklistCheck.rule);
  if (!blacklistCheck.passed) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, blacklistCheck.reason, {}, false, '', '', deviceType, blacklistCheck.rule, false, 0, 'MEMBER_BLACKLISTED');
    return { 
      success: false, 
      code: 'MEMBER_BLACKLISTED', 
      message: blacklistCheck.reason, 
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: matchedRules 
      } 
    };
  }
  
  let ptQuery = 'SELECT * FROM personal_training WHERE member_id = ? AND status = 1';
  const params = [member.id];
  
  if (ptId) {
    ptQuery += ' AND id = ?';
    params.push(ptId);
  }
  
  ptQuery += ' ORDER BY scheduled_at ASC LIMIT 1';
  
  const pt = await dbConfig.get(ptQuery, params);
  
  if (!pt) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.PT_NOT_SCHEDULED, {}, false, '', '', deviceType, { type: 'pt_not_scheduled' }, false, 0, 'PT_NOT_SCHEDULED');
    return { 
      success: false, 
      code: 'PT_NOT_SCHEDULED', 
      message: FAIL_REASONS.PT_NOT_SCHEDULED,
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'pt_not_scheduled' }] 
      }
    };
  }
  
  const duplicateCheck = await dbConfig.get(`
    SELECT 1 FROM pt_checkins 
    WHERE pt_id = ? AND member_id = ? AND DATE(checked_in_at) = DATE('now')
  `, [pt.id, member.id]);
  
  if (duplicateCheck) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, '该课程今日已签到', { pt_id: pt.id, course_name: pt.course_name }, false, '', '', deviceType, { type: 'duplicate_checkin', pt_id: pt.id }, true, 0, 'DUPLICATE_CHECKIN');
    return { 
      success: false, 
      code: 'DUPLICATE_CHECKIN', 
      message: '该课程今日已签到，请勿重复签到',
      data: { 
        member: { member_no: member.member_no, name: member.name },
        course: { id: pt.id, name: pt.course_name, scheduled_at: pt.scheduled_at },
        is_duplicate: true,
        device_type: deviceType,
        matched_rules: [...matchedRules, { type: 'duplicate_checkin', pt_id: pt.id }]
      }
    };
  }
  
  if (pt.store_id && pt.store_id !== store.id) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.STORE_NOT_ALLOWED, {}, false, '', '', deviceType, { type: 'store_not_allowed', pt_store: pt.store_id, current_store: store.id }, false, 0, 'STORE_NOT_ALLOWED');
    return { 
      success: false, 
      code: 'STORE_NOT_ALLOWED', 
      message: FAIL_REASONS.STORE_NOT_ALLOWED,
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'store_not_allowed' }] 
      }
    };
  }
  
  if (pt.remaining_sessions <= 0) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.PT_INSUFFICIENT, {}, false, '', '', deviceType, { type: 'pt_insufficient' }, false, 0, 'PT_INSUFFICIENT');
    return { 
      success: false, 
      code: 'PT_INSUFFICIENT', 
      message: FAIL_REASONS.PT_INSUFFICIENT,
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'pt_insufficient' }] 
      }
    };
  }
  
  if (pt.scheduled_at) {
    const scheduledTime = moment(pt.scheduled_at);
    const now = moment();
    const diffMinutes = scheduledTime.diff(now, 'minutes');
    
    if (diffMinutes > 30 || diffMinutes < -60) {
      await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.PT_NOT_SCHEDULED, {
        scheduled_at: pt.scheduled_at,
        diff_minutes: diffMinutes
      }, false, '', '', deviceType, { type: 'pt_time_not_match', scheduled_at: pt.scheduled_at, diff_minutes: diffMinutes }, false, 0, 'PT_NOT_SCHEDULED');
      return { 
        success: false, 
        code: 'PT_NOT_SCHEDULED', 
        message: `课程时间为 ${pt.scheduled_at}，请在课程开始前30分钟内签到`,
        data: { 
          scheduled_at: pt.scheduled_at,
          device_type: deviceType,
          matched_rules: [...matchedRules, { type: 'pt_time_not_match', scheduled_at: pt.scheduled_at }]
        }
      };
    }
  }
  
  await dbConfig.run(`
    UPDATE personal_training 
    SET remaining_sessions = remaining_sessions - 1, checked_in = 1, checked_in_at = CURRENT_TIMESTAMP
    WHERE id = ? AND remaining_sessions > 0
  `, [pt.id]);
  
  await dbConfig.run(`
    INSERT INTO pt_checkins (pt_id, member_id, store_id, checked_in_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
  `, [pt.id, member.id, store.id]);
  
  const updatedPt = await dbConfig.get('SELECT * FROM personal_training WHERE id = ?', [pt.id]);
  
  await logVerification(store.id, member.id, member.member_no, 'pt', true, null, {
    pt_id: pt.id,
    course_name: pt.course_name,
    before_sessions: pt.remaining_sessions,
    after_sessions: updatedPt.remaining_sessions
  }, false, '', '', deviceType, { type: 'pt_checkin_success', pt_id: pt.id, deducted: 1 }, false, 1, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '私教课签到成功',
    data: {
      member: { member_no: member.member_no, name: member.name },
      course: {
        id: pt.id,
        name: pt.course_name,
        scheduled_at: pt.scheduled_at,
        remaining_sessions: updatedPt.remaining_sessions,
        total_sessions: pt.total_sessions
      },
      store: { code: store.store_code, name: store.store_name },
      checkin_time: moment().format('YYYY-MM-DD HH:mm:ss'),
      deducted_times: 1,
      next_action: '前往训练区域',
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function verifyGroupClassCheckin(memberNo, classId, storeCode, deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    await logVerification(null, null, memberNo, 'group_class', false, '门店不存在', {}, false, '', '', deviceType, { type: 'invalid_store' }, false, 0, 'INVALID_STORE');
    return { success: false, code: 'INVALID_STORE', message: '门店不存在', data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] } };
  }
  
  const member = await getMemberByIdentifier(memberNo);
  if (!member) {
    await logVerification(store.id, null, memberNo, 'group_class', false, FAIL_REASONS.MEMBER_NOT_FOUND, {}, false, '', '', deviceType, { type: 'member_not_found' }, false, 0, 'MEMBER_NOT_FOUND');
    return { success: false, code: 'MEMBER_NOT_FOUND', message: FAIL_REASONS.MEMBER_NOT_FOUND, data: { device_type: deviceType, matched_rules: [{ type: 'member_not_found' }] } };
  }
  
  const matchedRules = [];
  
  const deviceCheck = checkDevicePermission(member, deviceType);
  matchedRules.push(deviceCheck.rule);
  if (!deviceCheck.passed) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, deviceCheck.reason, {}, false, '', '', deviceType, deviceCheck.rule, false, 0, 'DEVICE_NOT_ALLOWED');
    return { 
      success: false, 
      code: 'DEVICE_NOT_ALLOWED', 
      message: deviceCheck.reason,
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: matchedRules 
      } 
    };
  }
  
  const gc = await dbConfig.get('SELECT * FROM group_classes WHERE id = ? AND status = 1', [classId]);
  if (!gc) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, '团课不存在', {}, false, '', '', deviceType, { type: 'class_not_found' }, false, 0, 'CLASS_NOT_FOUND');
    return { 
      success: false, 
      code: 'CLASS_NOT_FOUND', 
      message: '团课不存在',
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'class_not_found' }] 
      } 
    };
  }
  
  if (gc.store_id !== store.id) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, FAIL_REASONS.STORE_NOT_ALLOWED, {}, false, '', '', deviceType, { type: 'store_not_allowed', class_store: gc.store_id, current_store: store.id }, false, 0, 'STORE_NOT_ALLOWED');
    return { 
      success: false, 
      code: 'STORE_NOT_ALLOWED', 
      message: FAIL_REASONS.STORE_NOT_ALLOWED,
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'store_not_allowed' }] 
      } 
    };
  }
  
  const registration = await dbConfig.get(`
    SELECT * FROM group_class_registrations 
    WHERE class_id = ? AND member_id = ?
  `, [classId, member.id]);
  
  if (!registration) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, FAIL_REASONS.GC_NOT_REGISTERED, {}, false, '', '', deviceType, { type: 'gc_not_registered', class_id: classId }, false, 0, 'GC_NOT_REGISTERED');
    return { 
      success: false, 
      code: 'GC_NOT_REGISTERED', 
      message: FAIL_REASONS.GC_NOT_REGISTERED,
      data: { 
        member: { member_no: member.member_no, name: member.name },
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'gc_not_registered' }] 
      } 
    };
  }
  
  if (registration.checked_in === 1) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, '已签到，请勿重复签到', { class_id: classId, class_name: gc.class_name }, false, '', '', deviceType, { type: 'duplicate_checkin', class_id: classId }, true, 0, 'ALREADY_CHECKED_IN');
    return { 
      success: false, 
      code: 'ALREADY_CHECKED_IN', 
      message: '已签到，请勿重复签到',
      data: { 
        member: { member_no: member.member_no, name: member.name },
        class: { id: gc.id, name: gc.class_name, class_time: gc.class_time },
        is_duplicate: true,
        device_type: deviceType,
        matched_rules: [...matchedRules, { type: 'duplicate_checkin' }]
      } 
    };
  }
  
  if (registration.is_waitlist === 1) {
    if (gc.registered_count >= gc.capacity) {
      await logVerification(store.id, member.id, member.member_no, 'group_class', false, '候补会员，课程已满', { class_id: classId, class_name: gc.class_name }, false, '', '', deviceType, { type: 'waitlist_full', class_id: classId }, false, 0, 'WAITLIST_FULL');
      return { 
        success: false, 
        code: 'WAITLIST_FULL', 
        message: '您当前为候补状态，课程已满员，请等待通知',
        data: { 
          member: { member_no: member.member_no, name: member.name },
          device_type: deviceType,
          matched_rules: [...matchedRules, { type: 'waitlist_full' }]
        } 
      };
    }
    
    await dbConfig.run(`
      UPDATE group_class_registrations 
      SET is_waitlist = 0, checked_in = 1, checked_in_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [registration.id]);
    
    await dbConfig.run(`
      UPDATE group_classes 
      SET registered_count = registered_count + 1, waitlist_count = waitlist_count - 1
      WHERE id = ?
    `, [classId]);
    
    await logVerification(store.id, member.id, member.member_no, 'group_class_waitlist_upgrade', true, null, {
      class_id: classId,
      class_name: gc.class_name
    }, false, '', '', deviceType, { type: 'waitlist_upgraded', class_id: classId }, false, 0, null);
    
    return {
      success: true,
      code: 'WAITLIST_UPGRADED',
      message: '候补转正成功，欢迎上课',
      data: {
        member: { member_no: member.member_no, name: member.name },
        class: { id: gc.id, name: gc.class_name, class_time: gc.class_time },
        is_upgraded: true,
        checkin_time: moment().format('YYYY-MM-DD HH:mm:ss'),
        next_action: '进入教室',
        matched_rules: matchedRules,
        device_type: deviceType
      }
    };
  }
  
  await dbConfig.run(`
    UPDATE group_class_registrations 
    SET checked_in = 1, checked_in_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [registration.id]);
  
  await logVerification(store.id, member.id, member.member_no, 'group_class', true, null, {
    class_id: classId,
    class_name: gc.class_name
  }, false, '', '', deviceType, { type: 'gc_checkin_success', class_id: classId }, false, 0, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '团课签到成功',
    data: {
      member: { member_no: member.member_no, name: member.name },
      class: { id: gc.id, name: gc.class_name, class_time: gc.class_time },
      is_upgraded: false,
      checkin_time: moment().format('YYYY-MM-DD HH:mm:ss'),
      next_action: '进入教室',
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function identifyMember(identifier, storeCode, deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    await logVerification(null, null, identifier, 'identify', false, '门店不存在', {}, false, '', '', deviceType, { type: 'invalid_store' }, false, 0, 'INVALID_STORE');
    return { 
      success: false, 
      code: 'INVALID_STORE', 
      message: '门店不存在',
      data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] }
    };
  }
  
  const matchedRules = [];
  
  const member = await getMemberByIdentifier(identifier);
  
  if (!member) {
    await logVerification(store.id, null, identifier, 'identify', false, '会员不存在', { identifier }, false, '', '', deviceType, { type: 'member_not_found', identifier }, false, 0, 'MEMBER_NOT_FOUND');
    return {
      success: false,
      code: 'MEMBER_NOT_FOUND',
      message: '会员不存在',
      data: { 
        identifier, 
        store: { code: store.store_code, name: store.store_name },
        device_type: deviceType,
        matched_rules: [...matchedRules, { type: 'member_not_found' }]
      }
    };
  }
  
  let allowedStores = [];
  try {
    allowedStores = JSON.parse(member.allowed_stores || '[]');
  } catch (e) {
    allowedStores = [];
  }
  
  let deviceRestrictions = null;
  try {
    deviceRestrictions = JSON.parse(member.device_restrictions || 'null');
  } catch (e) {
    deviceRestrictions = null;
  }
  
  matchedRules.push({ type: 'identify_success', member_no: member.member_no });
  
  await logVerification(store.id, member.id, member.member_no, 'identify', true, null, { identifier }, false, '', '', deviceType, { type: 'identify_success' }, false, 0, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '会员识别成功',
    data: {
      member: {
        member_no: member.member_no,
        name: member.name,
        phone: member.phone,
        card_type: member.card_type,
        remaining_times: member.remaining_times,
        total_times: member.total_times,
        valid_start: member.valid_start,
        valid_end: member.valid_end,
        allowed_stores: allowedStores,
        max_companions: member.max_companions,
        is_blacklisted: member.is_blacklisted === 1,
        blacklist_reason: member.blacklist_reason,
        device_restrictions: deviceRestrictions,
        status: member.status
      },
      store: { code: store.store_code, name: store.store_name },
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function registerTemporaryRelease(storeCode, visitorInfo, operator, deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    await logVerification(null, null, null, 'temporary_release', false, '门店不存在', {}, false, '', operator, deviceType, { type: 'invalid_store' }, false, 0, 'INVALID_STORE');
    return { success: false, code: 'INVALID_STORE', message: '门店不存在', data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] } };
  }
  
  const matchedRules = [];
  
  const expiresAt = moment().add(visitorInfo.valid_hours || 4, 'hours').format('YYYY-MM-DD HH:mm:ss');
  
  const result = await dbConfig.run(`
    INSERT INTO temporary_releases 
    (store_id, member_no, visitor_name, visitor_phone, release_reason, 
     operator, valid_hours, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    store.id,
    visitorInfo.member_no || null,
    visitorInfo.visitor_name || '',
    visitorInfo.visitor_phone || '',
    visitorInfo.release_reason,
    operator,
    visitorInfo.valid_hours || 4,
    expiresAt
  ]);
  
  const releaseId = result.lastInsertId;
  if (!releaseId) {
    await logVerification(store.id, null, visitorInfo.member_no, 'temporary_release', false, '创建临时放行记录失败', {}, false, '', operator, deviceType, { type: 'create_failed' }, false, 0, 'INTERNAL_ERROR');
    return { success: false, code: 'INTERNAL_ERROR', message: '创建临时放行记录失败', data: { device_type: deviceType, matched_rules: [...matchedRules, { type: 'create_failed' }] } };
  }
  
  const release = await dbConfig.get('SELECT * FROM temporary_releases WHERE id = ?', [releaseId]);
  
  matchedRules.push({ type: 'temporary_release_created', release_id: releaseId });
  
  let logMemberId = null;
  let logMemberNo = visitorInfo.member_no || null;
  
  if (visitorInfo.member_no) {
    const member = await getMemberByIdentifier(visitorInfo.member_no);
    if (member) {
      logMemberId = member.id;
    }
  }
  
  await logVerification(store.id, logMemberId, logMemberNo, 'temporary_release', true, null, {
    release_id: release.id,
    release_reason: visitorInfo.release_reason,
    visitor_name: visitorInfo.visitor_name
  }, true, visitorInfo.release_reason, operator, deviceType, { type: 'temporary_release_created', release_id: releaseId }, false, 0, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '临时放行登记成功',
    data: {
      release_id: release.id,
      visitor_name: release.visitor_name,
      visitor_phone: release.visitor_phone,
      member_no: release.member_no,
      release_reason: release.release_reason,
      operator: release.operator,
      valid_hours: release.valid_hours,
      expires_at: release.expires_at,
      store: { code: store.store_code, name: store.store_name },
      created_at: release.created_at,
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function verifyTemporaryRelease(releaseId, storeCode, deviceType = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    await logVerification(null, null, null, 'temporary_release_entry', false, '门店不存在', {}, false, '', '', deviceType, { type: 'invalid_store' }, false, 0, 'INVALID_STORE');
    return { success: false, code: 'INVALID_STORE', message: '门店不存在', data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] } };
  }
  
  const matchedRules = [];
  
  const release = await dbConfig.get('SELECT * FROM temporary_releases WHERE id = ?', [releaseId]);
  
  if (!release) {
    await logVerification(store.id, null, null, 'temporary_release_entry', false, '临时放行记录不存在', { release_id: releaseId }, false, '', '', deviceType, { type: 'release_not_found', release_id: releaseId }, false, 0, 'RELEASE_NOT_FOUND');
    return { 
      success: false, 
      code: 'RELEASE_NOT_FOUND', 
      message: '临时放行记录不存在',
      data: { device_type: deviceType, matched_rules: [...matchedRules, { type: 'release_not_found' }] } 
    };
  }
  
  if (release.store_id !== store.id) {
    await logVerification(store.id, null, release.member_no, 'temporary_release_entry', false, FAIL_REASONS.STORE_NOT_ALLOWED, { release_store: release.store_id, current_store: store.id }, false, release.release_reason, '', deviceType, { type: 'store_not_allowed', release_store: release.store_id, current_store: store.id }, false, 0, 'STORE_NOT_ALLOWED');
    return { 
      success: false, 
      code: 'STORE_NOT_ALLOWED', 
      message: FAIL_REASONS.STORE_NOT_ALLOWED,
      data: { device_type: deviceType, matched_rules: [...matchedRules, { type: 'store_not_allowed' }] } 
    };
  }
  
  if (release.used === 1) {
    await logVerification(store.id, null, release.member_no, 'temporary_release_entry', false, FAIL_REASONS.TEMP_RELEASE_USED, { release_id: releaseId }, false, release.release_reason, '', deviceType, { type: 'release_used', release_id: releaseId }, true, 0, 'RELEASE_USED');
    return { 
      success: false, 
      code: 'RELEASE_USED', 
      message: FAIL_REASONS.TEMP_RELEASE_USED,
      data: { 
        is_duplicate: true,
        device_type: deviceType, 
        matched_rules: [...matchedRules, { type: 'release_used' }] 
      } 
    };
  }
  
  if (moment().isAfter(moment(release.expires_at))) {
    await logVerification(store.id, null, release.member_no, 'temporary_release_entry', false, FAIL_REASONS.TEMP_RELEASE_EXPIRED, { release_id: releaseId, expires_at: release.expires_at }, false, release.release_reason, '', deviceType, { type: 'release_expired', release_id: releaseId, expires_at: release.expires_at }, false, 0, 'RELEASE_EXPIRED');
    return { 
      success: false, 
      code: 'RELEASE_EXPIRED', 
      message: FAIL_REASONS.TEMP_RELEASE_EXPIRED,
      data: { 
        expires_at: release.expires_at,
        device_type: deviceType,
        matched_rules: [...matchedRules, { type: 'release_expired' }]
      }
    };
  }
  
  matchedRules.push({ type: 'release_valid', release_id: releaseId });
  
  await dbConfig.run('UPDATE temporary_releases SET used = 1 WHERE id = ?', [releaseId]);
  
  await logVerification(store.id, null, release.member_no, 'temporary_release_entry', true, null, {
    release_id: releaseId,
    visitor_name: release.visitor_name
  }, true, release.release_reason, release.operator, deviceType, { type: 'release_verified', release_id: releaseId }, false, 1, null);
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '临时放行核验通过',
    data: {
      release_id: release.id,
      visitor_name: release.visitor_name,
      visitor_phone: release.visitor_phone,
      member_no: release.member_no,
      release_reason: release.release_reason,
      operator: release.operator,
      entry_time: moment().format('YYYY-MM-DD HH:mm:ss'),
      store: { code: store.store_code, name: store.store_name },
      next_action: '入场',
      deducted_times: 1,
      matched_rules: matchedRules,
      device_type: deviceType
    }
  };
}

async function getVerificationLogs(storeCode, filters = {}) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  let baseQuery = `
    FROM verification_logs vl
    LEFT JOIN stores s ON vl.store_id = s.id
    LEFT JOIN members m ON vl.member_id = m.id
    WHERE vl.store_id = ?
  `;
  const params = [store.id];
  
  if (filters.member_no) {
    baseQuery += ' AND vl.member_no = ?';
    params.push(filters.member_no);
  }
  
  if (filters.start_date) {
    baseQuery += ' AND DATE(vl.created_at) >= ?';
    params.push(filters.start_date);
  }
  
  if (filters.end_date) {
    baseQuery += ' AND DATE(vl.created_at) <= ?';
    params.push(filters.end_date);
  }
  
  if (filters.verification_type) {
    baseQuery += ' AND vl.verification_type = ?';
    params.push(filters.verification_type);
  }
  
  if (filters.result !== undefined) {
    baseQuery += ' AND vl.result = ?';
    params.push(filters.result ? 1 : 0);
  }
  
  const countQuery = 'SELECT COUNT(*) as total ' + baseQuery;
  const { total } = await dbConfig.get(countQuery, params);
  
  let query = 'SELECT vl.*, s.store_name, m.name as member_name ' + baseQuery + ' ORDER BY vl.created_at DESC';
  
  const page = filters.page || 1;
  const pageSize = filters.page_size || 20;
  const offset = (page - 1) * pageSize;
  
  query += ' LIMIT ? OFFSET ?';
  const queryParams = [...params, pageSize, offset];
  
  const logs = await dbConfig.all(query, queryParams);
  
  const formattedLogs = logs.map(log => ({
    id: log.id,
    member_no: log.member_no,
    member_name: log.member_name,
    verification_type: log.verification_type,
    result: log.result === 1,
    fail_reason: log.fail_reason,
    fail_code: log.fail_code,
    device_type: log.device_type,
    matched_rule: log.matched_rule ? JSON.parse(log.matched_rule) : null,
    is_duplicate: log.is_duplicate === 1,
    deducted_times: log.deducted_times || 0,
    is_temporary_release: log.is_temporary_release === 1,
    release_reason: log.release_reason,
    operator: log.operator,
    extra_data: log.extra_data ? JSON.parse(log.extra_data) : null,
    store_code: storeCode,
    store_name: log.store_name,
    created_at: log.created_at
  }));
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '查询成功',
    data: {
      list: formattedLogs,
      pagination: {
        page: page,
        page_size: pageSize,
        total: total,
        total_pages: Math.ceil(total / pageSize)
      }
    }
  };
}

async function getDailyTraffic(storeCode, date = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const targetDate = date || moment().format('YYYY-MM-DD');
  
  const trafficData = await dbConfig.all(`
    SELECT 
      verification_type,
      result,
      COUNT(*) as count
    FROM verification_logs
    WHERE store_id = ? AND DATE(created_at) = ?
    GROUP BY verification_type, result
  `, [store.id, targetDate]);
  
  const hourStats = await dbConfig.all(`
    SELECT 
      strftime('%H', created_at) as hour,
      COUNT(*) as count
    FROM verification_logs
    WHERE store_id = ? AND DATE(created_at) = ? AND result = 1
    GROUP BY strftime('%H', created_at)
    ORDER BY hour
  `, [store.id, targetDate]);
  
  const totalSuccess = trafficData.filter(d => d.result === 1).reduce((sum, d) => sum + d.count, 0);
  const totalFail = trafficData.filter(d => d.result === 0).reduce((sum, d) => sum + d.count, 0);
  
  const typeBreakdown = {};
  trafficData.forEach(d => {
    if (!typeBreakdown[d.verification_type]) {
      typeBreakdown[d.verification_type] = { success: 0, fail: 0 };
    }
    if (d.result === 1) {
      typeBreakdown[d.verification_type].success += d.count;
    } else {
      typeBreakdown[d.verification_type].fail += d.count;
    }
  });
  
  const failReasons = await dbConfig.all(`
    SELECT 
      fail_reason,
      COUNT(*) as count
    FROM verification_logs
    WHERE store_id = ? AND DATE(created_at) = ? AND result = 0
    GROUP BY fail_reason
    ORDER BY count DESC
    LIMIT 10
  `, [store.id, targetDate]);
  
  const hourlyDistribution = new Array(24).fill(0);
  hourStats.forEach(h => {
    hourlyDistribution[parseInt(h.hour)] = h.count;
  });
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '查询成功',
    data: {
      date: targetDate,
      store: { code: store.store_code, name: store.store_name },
      summary: {
        total_verifications: totalSuccess + totalFail,
        total_success: totalSuccess,
        total_fail: totalFail,
        success_rate: totalSuccess + totalFail > 0 
          ? ((totalSuccess / (totalSuccess + totalFail)) * 100).toFixed(2) + '%'
          : '0%'
      },
      type_breakdown: typeBreakdown,
      fail_reasons: failReasons,
      hourly_distribution: hourlyDistribution,
      peak_hour: hourStats.length > 0 
        ? hourStats.reduce((max, h) => h.count > max.count ? h : max, hourStats[0]).hour + ':00'
        : null
    }
  };
}

async function verifyBatch(storeCode, items, deviceType = null, operator = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { 
      success: false, 
      code: 'INVALID_STORE', 
      message: '门店不存在',
      data: { device_type: deviceType, matched_rules: [{ type: 'invalid_store' }] } 
    };
  }
  
  const results = [];
  
  for (const item of items) {
    try {
      let result;
      
      if (item.type === 'member_entry') {
        result = await verifyMemberEntry(
          item.identifier, 
          storeCode, 
          item.companion_count || 0, 
          item.credential_type || 'member_no', 
          deviceType
        );
      } else if (item.type === 'pt_checkin') {
        result = await verifyPersonalTraining(
          item.member_no,
          storeCode,
          item.pt_id,
          deviceType
        );
      } else if (item.type === 'gc_checkin') {
        result = await verifyGroupClassCheckin(
          item.member_no,
          item.class_id,
          storeCode,
          deviceType
        );
      } else if (item.type === 'experience_card') {
        result = await verifyExperienceCard(
          item.card_no,
          storeCode,
          deviceType
        );
      } else if (item.type === 'temporary_release') {
        result = await verifyTemporaryRelease(
          item.release_id,
          storeCode,
          deviceType
        );
      } else if (item.type === 'register_temporary') {
        result = await registerTemporaryRelease(
          storeCode,
          item.visitor_info,
          operator || 'batch',
          deviceType
        );
      } else {
        result = {
          success: false,
          code: 'INVALID_TYPE',
          message: '不支持的核验类型',
          data: { 
            type: item.type,
            device_type: deviceType,
            matched_rules: [{ type: 'invalid_type', requested_type: item.type }]
          }
        };
      }
      
      const deductedTimes = result?.data?.deducted_times || 0;
      const passed = result?.success || false;
      
      results.push({
        index: item.index || items.indexOf(item),
        type: item.type,
        identifier: item.identifier || item.member_no || item.card_no || item.release_id,
        passed: passed,
        code: result.code,
        message: result.message,
        data: result.data,
        failed_reason: !passed ? result.message : null,
        deducted_times: deductedTimes,
        next_action: result.data?.next_action || (passed ? '正常入场' : '前台处理')
      });
      
    } catch (error) {
      results.push({
        index: item.index || items.indexOf(item),
        type: item.type,
        identifier: item.identifier || item.member_no || item.card_no || item.release_id,
        passed: false,
        code: 'INTERNAL_ERROR',
        message: '处理异常：' + error.message,
        failed_reason: '系统内部错误',
        deducted_times: 0,
        next_action: '请重试或联系管理员',
        data: { device_type: deviceType }
      });
    }
  }
  
  const summary = {
    total: items.length,
    passed: results.filter(r => r.passed).length,
    failed: results.filter(r => !r.passed).length,
    total_deducted_times: results.reduce((sum, r) => sum + r.deducted_times, 0)
  };
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '批量核验完成',
    data: {
      summary: summary,
      results: results,
      device_type: deviceType
    }
  };
}

async function getMemberDailyView(memberNo, storeCode, date = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const member = await getMemberByIdentifier(memberNo);
  if (!member) {
    return { success: false, code: 'MEMBER_NOT_FOUND', message: '会员不存在' };
  }
  
  const targetDate = date || moment().format('YYYY-MM-DD');
  
  const logs = await dbConfig.all(`
    SELECT vl.*, s.store_name 
    FROM verification_logs vl
    LEFT JOIN stores s ON vl.store_id = s.id
    WHERE vl.member_no = ? AND DATE(vl.created_at) = ?
    ORDER BY vl.created_at ASC
  `, [memberNo, targetDate]);
  
  const formattedLogs = logs.map(log => ({
    id: log.id,
    type: log.verification_type,
    result: log.result === 1,
    result_text: log.result === 1 ? '成功' : '失败',
    fail_reason: log.fail_reason,
    fail_code: log.fail_code,
    device_type: log.device_type,
    matched_rule: log.matched_rule ? JSON.parse(log.matched_rule) : null,
    is_duplicate: log.is_duplicate === 1,
    deducted_times: log.deducted_times || 0,
    is_temporary_release: log.is_temporary_release === 1,
    release_reason: log.release_reason,
    operator: log.operator,
    extra_data: log.extra_data ? JSON.parse(log.extra_data) : null,
    store_name: log.store_name,
    time: moment(log.created_at).format('HH:mm:ss'),
    created_at: log.created_at
  }));
  
  const typeMap = {
    'member_entry': '入场核验',
    'experience': '体验卡核销',
    'personal_training': '私教课签到',
    'group_class': '团课签到',
    'group_class_waitlist_upgrade': '团课候补转正',
    'identify': '会员识别',
    'temporary_release': '临时放行登记',
    'temporary_release_entry': '临时放行进店'
  };
  
  const stats = {
    total_attempts: logs.length,
    success_count: logs.filter(l => l.result === 1).length,
    fail_count: logs.filter(l => l.result === 0).length,
    duplicate_attempts: logs.filter(l => l.is_duplicate === 1).length,
    total_deducted_times: logs.reduce((sum, l) => sum + (l.deducted_times || 0), 0),
    has_pt_checkin: logs.some(l => l.verification_type === 'personal_training' && l.result === 1),
    has_gc_checkin: logs.some(l => l.verification_type === 'group_class' && l.result === 1),
    has_temporary_release: logs.some(l => l.verification_type === 'temporary_release_entry' && l.result === 1),
    entry_types: [...new Set(logs.map(l => typeMap[l.verification_type] || l.verification_type))]
  };
  
  const timeline = formattedLogs.map(log => ({
    time: log.time,
    type: log.type,
    type_text: typeMap[log.type] || log.type,
    result_text: log.result_text,
    detail: log.result 
      ? (log.type === 'member_entry' 
          ? `入场${log.deducted_times > 0 ? `（扣${log.deducted_times}次）` : ''}`
          : log.type === 'experience'
            ? `核销体验卡（扣${log.deducted_times}次）`
            : log.type === 'personal_training'
              ? '私教课签到'
              : log.type === 'group_class'
                ? '团课签到'
                : log.type === 'group_class_waitlist_upgrade'
                  ? '团课候补转正'
                  : log.type === 'temporary_release'
                    ? `临时放行登记：${log.release_reason}`
                    : log.type === 'temporary_release_entry'
                      ? `临时放行进店：${log.release_reason}`
                      : '操作成功')
      : log.is_duplicate
        ? `重复${log.type === 'personal_training' ? '私教课签到' : log.type === 'group_class' ? '团课签到' : '操作'}`
        : log.fail_reason || '操作失败',
    deducted_times: log.deducted_times,
    store_name: log.store_name
  }));
  
  let allowedStores = [];
  try {
    allowedStores = JSON.parse(member.allowed_stores || '[]');
  } catch (e) {
    allowedStores = [];
  }
  
  let deviceRestrictions = null;
  try {
    deviceRestrictions = JSON.parse(member.device_restrictions || 'null');
  } catch (e) {
    deviceRestrictions = null;
  }
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '查询成功',
    data: {
      date: targetDate,
      member: {
        member_no: member.member_no,
        name: member.name,
        phone: member.phone,
        card_type: member.card_type,
        remaining_times: member.remaining_times,
        total_times: member.total_times,
        valid_start: member.valid_start,
        valid_end: member.valid_end,
        allowed_stores: allowedStores,
        device_restrictions: deviceRestrictions,
        status: member.status
      },
      statistics: stats,
      timeline: timeline,
      raw_logs: formattedLogs
    }
  };
}

module.exports = {
  FAIL_REASONS,
  verifyMemberEntry,
  verifyExperienceCard,
  verifyPersonalTraining,
  verifyGroupClassCheckin,
  identifyMember,
  registerTemporaryRelease,
  verifyTemporaryRelease,
  getVerificationLogs,
  getDailyTraffic,
  verifyBatch,
  getMemberDailyView,
  getMemberByIdentifier,
  getStoreByCode
};
