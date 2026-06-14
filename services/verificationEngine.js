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
      detail: member.blacklist_reason
    };
  }
  return { passed: true };
}

function checkValidityPeriod(member) {
  const now = moment();
  const start = moment(member.valid_start);
  const end = moment(member.valid_end);
  
  if (now.isBefore(start, 'day')) {
    return {
      passed: false,
      reason: FAIL_REASONS.CARD_NOT_ACTIVE,
      detail: `会员卡有效期从 ${member.valid_start} 开始`
    };
  }
  
  if (now.isAfter(end, 'day')) {
    return {
      passed: false,
      reason: FAIL_REASONS.CARD_EXPIRED,
      detail: `会员卡已于 ${member.valid_end} 过期`
    };
  }
  
  return { passed: true };
}

function checkRemainingTimes(member, requiredTimes = 1) {
  const remaining = parseInt(member.remaining_times) || 0;
  if (remaining < requiredTimes) {
    return {
      passed: false,
      reason: FAIL_REASONS.INSUFFICIENT_TIMES,
      detail: `剩余次数: ${remaining}, 需要: ${requiredTimes}`
    };
  }
  return { passed: true };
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
      detail: `允许门店: ${allowedStores.join(', ')}`
    };
  }
  
  return { passed: true };
}

function checkTimeRestrictions(member) {
  let restrictions = [];
  try {
    restrictions = JSON.parse(member.time_restrictions || '[]');
  } catch (e) {
    restrictions = [];
  }
  
  if (restrictions.length === 0) {
    return { passed: true };
  }
  
  const now = moment();
  const currentDay = now.day();
  const currentTime = now.format('HH:mm');
  
  const isAllowed = restrictions.some(rule => {
    if (!rule.days.includes(currentDay)) return false;
    return currentTime >= rule.start && currentTime <= rule.end;
  });
  
  if (!isAllowed) {
    return {
      passed: false,
      reason: FAIL_REASONS.TIME_RESTRICTED,
      detail: `当前时段不允许入场`
    };
  }
  
  return { passed: true };
}

function checkCompanionLimit(member, companionCount) {
  if (companionCount > member.max_companions) {
    return {
      passed: false,
      reason: FAIL_REASONS.COMPANION_LIMIT_EXCEEDED,
      detail: `最多允许 ${member.max_companions} 人同行`
    };
  }
  return { passed: true };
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

async function logVerification(storeId, memberId, memberNo, type, result, failReason, extraData = {}, isTempRelease = false, releaseReason = '', operator = '') {
  await dbConfig.run(`
    INSERT INTO verification_logs 
    (store_id, member_id, member_no, verification_type, result, fail_reason, 
     is_temporary_release, release_reason, operator, extra_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [storeId, memberId, memberNo, type, result ? 1 : 0, failReason, 
     isTempRelease ? 1 : 0, releaseReason, operator, JSON.stringify(extraData)]);
}

async function verifyMemberEntry(memberNo, storeCode, companionCount = 0, credentialType = 'member_no') {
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
    await logVerification(store.id, null, memberNo, 'entry', false, FAIL_REASONS.MEMBER_NOT_FOUND, { credentialType });
    return {
      success: false,
      code: 'MEMBER_NOT_FOUND',
      message: FAIL_REASONS.MEMBER_NOT_FOUND,
      data: {
        store: { code: store.store_code, name: store.store_name }
      }
    };
  }
  
  if (member.status !== 1) {
    await logVerification(store.id, member.id, member.member_no, 'entry', false, '会员卡已停用', { credentialType });
    return {
      success: false,
      code: 'MEMBER_DISABLED',
      message: '会员卡已停用',
      data: {
        member: { member_no: member.member_no, name: member.name },
        store: { code: store.store_code, name: store.store_name }
      }
    };
  }
  
  const checks = [
    checkBlacklist(member),
    checkValidityPeriod(member),
    checkRemainingTimes(member, 1),
    checkStorePermission(member, storeCode),
    checkTimeRestrictions(member),
    checkCompanionLimit(member, companionCount)
  ];
  
  for (const check of checks) {
    if (!check.passed) {
      await logVerification(store.id, member.id, member.member_no, 'entry', false, check.reason, { 
        credentialType, companionCount, detail: check.detail 
      });
      return {
        success: false,
        code: check.reason,
        message: check.reason,
        data: {
          member: { 
            member_no: member.member_no, 
            name: member.name,
            card_type: member.card_type,
            remaining_times: member.remaining_times
          },
          store: { code: store.store_code, name: store.store_name },
          fail_detail: check.detail
        }
      };
    }
  }
  
  const deductSuccess = await deductTimes(member.id, 1);
  if (!deductSuccess) {
    await logVerification(store.id, member.id, member.member_no, 'entry', false, FAIL_REASONS.INSUFFICIENT_TIMES, { credentialType });
    return {
      success: false,
      code: 'INSUFFICIENT_TIMES',
      message: FAIL_REASONS.INSUFFICIENT_TIMES,
      data: {
        member: { member_no: member.member_no, name: member.name },
        store: { code: store.store_code, name: store.store_name }
      }
    };
  }
  
  const updatedMember = await dbConfig.get('SELECT * FROM members WHERE id = ?', [member.id]);
  
  await logVerification(store.id, member.id, member.member_no, 'entry', true, null, { 
    credentialType, companionCount, before_times: member.remaining_times, after_times: updatedMember.remaining_times 
  });
  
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
      next_action: '入场'
    }
  };
}

async function verifyExperienceCard(cardNo, storeCode) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const card = await dbConfig.get('SELECT * FROM experience_cards WHERE card_no = ?', [cardNo]);
  
  if (!card) {
    await logVerification(store.id, null, cardNo, 'experience', false, FAIL_REASONS.EXPERIENCE_CARD_INVALID);
    return { success: false, code: 'EXPERIENCE_CARD_INVALID', message: FAIL_REASONS.EXPERIENCE_CARD_INVALID };
  }
  
  if (card.used === 1) {
    await logVerification(store.id, card.member_id, cardNo, 'experience', false, FAIL_REASONS.EXPERIENCE_CARD_USED);
    return { success: false, code: 'EXPERIENCE_CARD_USED', message: FAIL_REASONS.EXPERIENCE_CARD_USED };
  }
  
  const now = moment();
  if (now.isBefore(moment(card.valid_start), 'day') || now.isAfter(moment(card.valid_end), 'day')) {
    await logVerification(store.id, card.member_id, cardNo, 'experience', false, FAIL_REASONS.EXPERIENCE_CARD_EXPIRED);
    return { 
      success: false, 
      code: 'EXPERIENCE_CARD_EXPIRED', 
      message: FAIL_REASONS.EXPERIENCE_CARD_EXPIRED,
      data: { valid_start: card.valid_start, valid_end: card.valid_end }
    };
  }
  
  if (card.store_id && card.store_id !== store.id) {
    await logVerification(store.id, card.member_id, cardNo, 'experience', false, FAIL_REASONS.STORE_NOT_ALLOWED);
    return { success: false, code: 'STORE_NOT_ALLOWED', message: FAIL_REASONS.STORE_NOT_ALLOWED };
  }
  
  await dbConfig.run(`
    UPDATE experience_cards 
    SET used = 1, used_at = CURRENT_TIMESTAMP, used_store_id = ?
    WHERE id = ?
  `, [store.id, card.id]);
  
  await logVerification(store.id, card.member_id, cardNo, 'experience', true, null, { card_id: card.id });
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '体验卡核销成功',
    data: {
      card_no: card.card_no,
      duration_days: card.duration_days,
      store: { code: store.store_code, name: store.store_name },
      used_at: moment().format('YYYY-MM-DD HH:mm:ss'),
      next_action: '入场体验'
    }
  };
}

async function verifyPersonalTraining(memberNo, storeCode, ptId = null) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const member = await getMemberByIdentifier(memberNo);
  if (!member) {
    await logVerification(store.id, null, memberNo, 'pt', false, FAIL_REASONS.MEMBER_NOT_FOUND);
    return { success: false, code: 'MEMBER_NOT_FOUND', message: FAIL_REASONS.MEMBER_NOT_FOUND };
  }
  
  const blacklistCheck = checkBlacklist(member);
  if (!blacklistCheck.passed) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, blacklistCheck.reason);
    return { success: false, code: blacklistCheck.reason, message: blacklistCheck.reason };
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
    await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.PT_NOT_SCHEDULED);
    return { success: false, code: 'PT_NOT_SCHEDULED', message: FAIL_REASONS.PT_NOT_SCHEDULED };
  }
  
  if (pt.store_id && pt.store_id !== store.id) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.STORE_NOT_ALLOWED);
    return { success: false, code: 'STORE_NOT_ALLOWED', message: FAIL_REASONS.STORE_NOT_ALLOWED };
  }
  
  if (pt.remaining_sessions <= 0) {
    await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.PT_INSUFFICIENT);
    return { success: false, code: 'PT_INSUFFICIENT', message: FAIL_REASONS.PT_INSUFFICIENT };
  }
  
  if (pt.scheduled_at) {
    const scheduledTime = moment(pt.scheduled_at);
    const now = moment();
    const diffMinutes = scheduledTime.diff(now, 'minutes');
    
    if (diffMinutes > 30 || diffMinutes < -60) {
      await logVerification(store.id, member.id, member.member_no, 'pt', false, FAIL_REASONS.PT_NOT_SCHEDULED, {
        scheduled_at: pt.scheduled_at,
        diff_minutes: diffMinutes
      });
      return { 
        success: false, 
        code: 'PT_NOT_SCHEDULED', 
        message: `课程时间为 ${pt.scheduled_at}，请在课程开始前30分钟内签到`,
        data: { scheduled_at: pt.scheduled_at }
      };
    }
  }
  
  await dbConfig.run(`
    UPDATE personal_training 
    SET remaining_sessions = remaining_sessions - 1
    WHERE id = ? AND remaining_sessions > 0
  `, [pt.id]);
  
  const updatedPt = await dbConfig.get('SELECT * FROM personal_training WHERE id = ?', [pt.id]);
  
  await logVerification(store.id, member.id, member.member_no, 'pt', true, null, {
    pt_id: pt.id,
    course_name: pt.course_name,
    before_sessions: pt.remaining_sessions,
    after_sessions: updatedPt.remaining_sessions
  });
  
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
      next_action: '前往训练区域'
    }
  };
}

async function verifyGroupClassCheckin(memberNo, classId, storeCode) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const member = await getMemberByIdentifier(memberNo);
  if (!member) {
    await logVerification(store.id, null, memberNo, 'group_class', false, FAIL_REASONS.MEMBER_NOT_FOUND);
    return { success: false, code: 'MEMBER_NOT_FOUND', message: FAIL_REASONS.MEMBER_NOT_FOUND };
  }
  
  const gc = await dbConfig.get('SELECT * FROM group_classes WHERE id = ? AND status = 1', [classId]);
  if (!gc) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, '团课不存在');
    return { success: false, code: 'CLASS_NOT_FOUND', message: '团课不存在' };
  }
  
  if (gc.store_id !== store.id) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, FAIL_REASONS.STORE_NOT_ALLOWED);
    return { success: false, code: 'STORE_NOT_ALLOWED', message: FAIL_REASONS.STORE_NOT_ALLOWED };
  }
  
  const registration = await dbConfig.get(`
    SELECT * FROM group_class_registrations 
    WHERE class_id = ? AND member_id = ?
  `, [classId, member.id]);
  
  if (!registration) {
    await logVerification(store.id, member.id, member.member_no, 'group_class', false, FAIL_REASONS.GC_NOT_REGISTERED);
    return { success: false, code: 'GC_NOT_REGISTERED', message: FAIL_REASONS.GC_NOT_REGISTERED };
  }
  
  if (registration.checked_in === 1) {
    return { 
      success: false, 
      code: 'ALREADY_CHECKED_IN', 
      message: '已签到，请勿重复签到' 
    };
  }
  
  if (registration.is_waitlist === 1) {
    if (gc.registered_count >= gc.capacity) {
      await logVerification(store.id, member.id, member.member_no, 'group_class', false, '候补会员，课程已满');
      return { 
        success: false, 
        code: 'WAITLIST_FULL', 
        message: '您当前为候补状态，课程已满员，请等待通知' 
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
    });
    
    return {
      success: true,
      code: 'WAITLIST_UPGRADED',
      message: '候补转正成功，欢迎上课',
      data: {
        member: { member_no: member.member_no, name: member.name },
        class: { id: gc.id, name: gc.class_name, class_time: gc.class_time },
        is_upgraded: true,
        checkin_time: moment().format('YYYY-MM-DD HH:mm:ss'),
        next_action: '进入教室'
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
  });
  
  return {
    success: true,
    code: 'SUCCESS',
    message: '团课签到成功',
    data: {
      member: { member_no: member.member_no, name: member.name },
      class: { id: gc.id, name: gc.class_name, class_time: gc.class_time },
      is_upgraded: false,
      checkin_time: moment().format('YYYY-MM-DD HH:mm:ss'),
      next_action: '进入教室'
    }
  };
}

async function identifyMember(identifier, storeCode) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const member = await getMemberByIdentifier(identifier);
  
  if (!member) {
    return {
      success: false,
      code: 'MEMBER_NOT_FOUND',
      message: '会员不存在',
      data: { identifier, store: { code: store.store_code, name: store.store_name } }
    };
  }
  
  let allowedStores = [];
  try {
    allowedStores = JSON.parse(member.allowed_stores || '[]');
  } catch (e) {
    allowedStores = [];
  }
  
  await logVerification(store.id, member.id, member.member_no, 'identify', true, null, { identifier });
  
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
        status: member.status
      },
      store: { code: store.store_code, name: store.store_name }
    }
  };
}

async function registerTemporaryRelease(storeCode, visitorInfo, operator) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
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
    return { success: false, code: 'INTERNAL_ERROR', message: '创建临时放行记录失败' };
  }
  
  const release = await dbConfig.get('SELECT * FROM temporary_releases WHERE id = ?', [releaseId]);
  
  if (visitorInfo.member_no) {
    const member = await getMemberByIdentifier(visitorInfo.member_no);
    if (member) {
      await logVerification(store.id, member.id, member.member_no, 'temporary_release', true, null, {
        release_id: release.id,
        release_reason: visitorInfo.release_reason
      }, true, visitorInfo.release_reason, operator);
    }
  }
  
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
      created_at: release.created_at
    }
  };
}

async function verifyTemporaryRelease(releaseId, storeCode) {
  const store = await getStoreByCode(storeCode);
  if (!store) {
    return { success: false, code: 'INVALID_STORE', message: '门店不存在' };
  }
  
  const release = await dbConfig.get('SELECT * FROM temporary_releases WHERE id = ?', [releaseId]);
  
  if (!release) {
    return { success: false, code: 'RELEASE_NOT_FOUND', message: '临时放行记录不存在' };
  }
  
  if (release.store_id !== store.id) {
    return { success: false, code: 'STORE_NOT_ALLOWED', message: FAIL_REASONS.STORE_NOT_ALLOWED };
  }
  
  if (release.used === 1) {
    return { success: false, code: 'RELEASE_USED', message: FAIL_REASONS.TEMP_RELEASE_USED };
  }
  
  if (moment().isAfter(moment(release.expires_at))) {
    return { 
      success: false, 
      code: 'RELEASE_EXPIRED', 
      message: FAIL_REASONS.TEMP_RELEASE_EXPIRED,
      data: { expires_at: release.expires_at }
    };
  }
  
  await dbConfig.run('UPDATE temporary_releases SET used = 1 WHERE id = ?', [releaseId]);
  
  await logVerification(store.id, null, release.member_no, 'temporary_release_entry', true, null, {
    release_id: releaseId,
    visitor_name: release.visitor_name
  }, true, release.release_reason, release.operator);
  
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
      next_action: '入场'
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
  getMemberByIdentifier,
  getStoreByCode
};
