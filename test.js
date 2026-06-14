const http = require('http');

const BASE_URL = 'http://localhost:3000/api/v1/verification';

function request(path, method, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE_URL + path);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: method,
      headers: {
        'Content-Type': 'application/json'
      }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(data);
        }
      });
    });

    req.on('error', reject);

    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

async function runTests() {
  console.log('\n══════════════════════════════════════════════════');
  console.log('  开始测试连锁健身房会员核验系统（增强版）');
  console.log('══════════════════════════════════════════════════\n');

  let passCount = 0;
  let failCount = 0;

  function testCase(name, expectedSuccess, actualResult, extraCheck = null) {
    const passed = actualResult.success === expectedSuccess && (extraCheck ? extraCheck(actualResult) : true);
    if (passed) {
      passCount++;
      console.log(`✅ ${name}`);
    } else {
      failCount++;
      console.log(`❌ ${name}`);
      console.log(`   期望: success=${expectedSuccess}`);
      console.log(`   实际: success=${actualResult.success}, code=${actualResult.code}, message=${actualResult.message}`);
      if (actualResult.data && actualResult.data.error) {
        console.log(`   错误详情: ${actualResult.data.error}`);
      }
    }
    return passed;
  }

  console.log('--- 1. 会员识别接口测试 ---\n');
  
  let result = await request('/identify', 'POST', { identifier: 'M001', store_code: 'ST001', device_type: 'gate' });
  testCase('正常会员识别（带设备类型）', true, result, r => r.data.device_type === 'gate');
  
  result = await request('/identify', 'POST', { identifier: '13800138001', store_code: 'ST001' });
  testCase('手机号识别会员', true, result);
  
  result = await request('/identify', 'POST', { identifier: 'INVALID', store_code: 'ST001' });
  testCase('不存在会员识别', false, result);
  
  result = await request('/identify', 'POST', { identifier: 'M005', store_code: 'ST001' });
  testCase('黑名单会员识别（返回黑名单标记）', true, result, r => r.data.member.is_blacklisted === true);

  console.log('\n--- 2. 入场校验接口测试（含设备权限） ---\n');
  
  result = await request('/entry', 'POST', { member_no: 'M001', store_code: 'ST001', device_type: 'gate' });
  testCase('闸机正常入场核验', true, result, r => r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/entry', 'POST', { member_no: 'M003', store_code: 'ST002', device_type: 'gate' });
  testCase('月卡会员闸机拒绝（设备权限限制）', false, result, r => r.code === 'DEVICE_NOT_ALLOWED' && r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/entry', 'POST', { member_no: 'M003', store_code: 'ST002', device_type: 'frontdesk' });
  testCase('月卡会员前台放行（设备权限通过）', true, result, r => r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/entry', 'POST', { member_no: 'M001', store_code: 'ST001', companion_count: 1, device_type: 'kiosk' });
  testCase('自助机带1人同行入场', true, result);
  
  result = await request('/entry', 'POST', { member_no: 'M001', store_code: 'ST001', companion_count: 5 });
  testCase('超出同行人数限制', false, result);
  
  result = await request('/entry', 'POST', { member_no: 'M005', store_code: 'ST001' });
  testCase('黑名单会员拦截', false, result, r => r.data.matched_rules.some(r => r.type === 'blacklist'));
  
  result = await request('/entry', 'POST', { member_no: 'M002', store_code: 'ST002' });
  testCase('门店权限拦截', false, result, r => r.data.matched_rules.some(r => r.type === 'store_permission'));
  
  result = await request('/entry', 'POST', { member_no: 'INVALID', store_code: 'ST001' });
  testCase('不存在会员拦截', false, result);

  console.log('\n--- 3. 体验卡核销接口测试 ---\n');
  
  result = await request('/experience-card', 'POST', { card_no: 'EXP001', store_code: 'ST001', device_type: 'frontdesk' });
  testCase('体验卡正常核销', true, result, r => r.data.deducted_times !== undefined && r.data.matched_rules !== undefined);
  
  result = await request('/experience-card', 'POST', { card_no: 'EXP001', store_code: 'ST001' });
  testCase('已使用体验卡拦截（带失败码）', false, result, r => r.code === 'EXPERIENCE_CARD_USED' && r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/experience-card', 'POST', { card_no: 'INVALID', store_code: 'ST001' });
  testCase('无效体验卡拦截', false, result);

  console.log('\n--- 4. 私教课签到接口测试（防重复） ---\n');
  
  result = await request('/personal-training', 'POST', { member_no: 'M001', store_code: 'ST001', pt_id: 1, device_type: 'frontdesk' });
  testCase('私教课正常签到', true, result, r => r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/personal-training', 'POST', { member_no: 'M001', store_code: 'ST001', pt_id: 1 });
  testCase('私教课重复签到拦截', false, result, r => r.code === 'DUPLICATE_CHECKIN' && r.data.is_duplicate === true && r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/personal-training', 'POST', { member_no: 'M004', store_code: 'ST001' });
  testCase('无预约私教课拦截', false, result);

  console.log('\n--- 5. 团课签到接口测试（防重复+设备权限） ---\n');
  
  result = await request('/group-class/checkin', 'POST', { member_no: 'M001', class_id: 1, store_code: 'ST001', device_type: 'kiosk' });
  testCase('团课正常签到', true, result, r => r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/group-class/checkin', 'POST', { member_no: 'M001', class_id: 1, store_code: 'ST001' });
  testCase('团课重复签到拦截（记录重复）', false, result, r => r.code === 'ALREADY_CHECKED_IN' && r.data.is_duplicate === true && r.data.matched_rules && r.data.matched_rules.length > 0);
  
  result = await request('/group-class/checkin', 'POST', { member_no: 'M003', class_id: 1, store_code: 'ST001' });
  testCase('团课候补转正', true, result);

  console.log('\n--- 6. 临时放行接口测试（完善日志） ---\n');
  
  result = await request('/temporary-release', 'POST', {
    store_code: 'ST001',
    release_reason: '设备故障临时放行',
    operator: '前台小王',
    visitor_name: '临时访客',
    visitor_phone: '13900139000',
    valid_hours: 2,
    device_type: 'frontdesk'
  });
  testCase('临时放行登记（带设备类型）', true, result, r => r.data.matched_rules && r.data.matched_rules.length > 0);
  
  let releaseId = null;
  if (result.success && result.data) {
    releaseId = result.data.release_id;
  }
  
  if (releaseId) {
    result = await request('/temporary-release/verify', 'POST', { release_id: releaseId, store_code: 'ST001', device_type: 'gate' });
    testCase('临时放行核验', true, result, r => r.data.deducted_times === 1 && r.data.matched_rules && r.data.matched_rules.length > 0);
    
    result = await request('/temporary-release/verify', 'POST', { release_id: releaseId, store_code: 'ST001' });
    testCase('已使用临时放行拦截（记录重复）', false, result, r => r.code === 'RELEASE_USED' && r.data.is_duplicate === true && r.data.matched_rules && r.data.matched_rules.length > 0);
  } else {
    console.log('❌ 临时放行核验（跳过，因为登记失败）');
    console.log('❌ 已使用临时放行拦截（跳过，因为登记失败）');
    failCount += 2;
  }

  console.log('\n--- 7. 批量核验接口测试 ---\n');
  
  result = await request('/batch', 'POST', {
    store_code: 'ST001',
    device_type: 'gate',
    operator: 'batch_test',
    items: [
      { type: 'member_entry', identifier: 'M001', companion_count: 0 },
      { type: 'member_entry', identifier: 'M002', companion_count: 0 },
      { type: 'experience_card', card_no: 'EXP002' },
      { type: 'pt_checkin', member_no: 'M002', pt_id: 2 },
      { type: 'invalid_type', identifier: 'TEST' }
    ]
  });
  testCase('批量核验接口', true, result, r => 
    r.data.summary.total === 5 && 
    r.data.summary.passed >= 2 && 
    r.data.summary.failed >= 2 &&
    r.data.results.length === 5
  );

  console.log('\n--- 8. 会员当日到店视图接口测试 ---\n');
  
  result = await request('/member-daily-view?member_no=M001&store_code=ST001', 'GET');
  testCase('会员当日到店视图', true, result, r => 
    r.data.member && r.data.member.member_no === 'M001' &&
    r.data.statistics && typeof r.data.statistics.total_attempts === 'number' &&
    Array.isArray(r.data.timeline) &&
    Array.isArray(r.data.raw_logs)
  );

  console.log('\n--- 9. 核验日志查询接口测试（新增字段） ---\n');
  
  result = await request('/logs?store_code=ST001&page=1&page_size=20', 'GET');
  testCase('查询核验日志（含新字段）', true, result, r => 
    r.data.list.some(log => log.fail_code !== undefined) &&
    r.data.list.some(log => log.matched_rule !== undefined) &&
    r.data.list.some(log => log.device_type !== undefined)
  );
  
  result = await request('/logs?store_code=ST001&result=true', 'GET');
  testCase('按结果筛选日志', true, result);
  
  result = await request('/logs?store_code=ST001&member_no=M001', 'GET');
  testCase('按会员筛选日志', true, result);

  console.log('\n--- 10. 当日客流汇总接口测试（含失败场景） ---\n');
  
  result = await request('/daily-traffic?store_code=ST001', 'GET');
  testCase('查询当日客流汇总（含失败统计）', true, result, r => 
    r.data.summary && typeof r.data.summary.total_verifications === 'number' &&
    r.data.type_breakdown &&
    r.data.fail_reasons && Array.isArray(r.data.fail_reasons)
  );

  console.log('\n══════════════════════════════════════════════════');
  console.log(`  测试完成: 通过 ${passCount} 项, 失败 ${failCount} 项`);
  console.log(`  通过率: ${((passCount / (passCount + failCount)) * 100).toFixed(1)}%`);
  console.log('══════════════════════════════════════════════════\n');

  if (failCount === 0) {
    console.log('🎉 所有测试通过！系统功能正常。\n');
  } else {
    console.log('⚠️  部分测试失败，请检查代码逻辑。\n');
  }

  process.exit(failCount > 0 ? 1 : 0);
}

console.log('等待服务就绪...');
setTimeout(() => {
  runTests().catch(err => {
    console.error('测试执行失败:', err);
    process.exit(1);
  });
}, 3000);
