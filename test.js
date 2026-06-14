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
  console.log('  开始测试连锁健身房会员核验系统');
  console.log('══════════════════════════════════════════════════\n');

  let passCount = 0;
  let failCount = 0;

  function testCase(name, expectedSuccess, actualResult) {
    const passed = actualResult.success === expectedSuccess;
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
  
  let result = await request('/identify', 'POST', { identifier: 'M001', store_code: 'ST001' });
  testCase('正常会员识别', true, result);
  
  result = await request('/identify', 'POST', { identifier: '13800138001', store_code: 'ST001' });
  testCase('手机号识别会员', true, result);
  
  result = await request('/identify', 'POST', { identifier: 'INVALID', store_code: 'ST001' });
  testCase('不存在会员识别', false, result);
  
  result = await request('/identify', 'POST', { identifier: 'M005', store_code: 'ST001' });
  testCase('黑名单会员识别（返回黑名单标记）', true, result);

  console.log('\n--- 2. 入场校验接口测试 ---\n');
  
  result = await request('/entry', 'POST', { member_no: 'M001', store_code: 'ST001' });
  testCase('正常入场核验', true, result);
  
  result = await request('/entry', 'POST', { member_no: 'M001', store_code: 'ST001', companion_count: 1 });
  testCase('带1人同行入场', true, result);
  
  result = await request('/entry', 'POST', { member_no: 'M001', store_code: 'ST001', companion_count: 5 });
  testCase('超出同行人数限制', false, result);
  
  result = await request('/entry', 'POST', { member_no: 'M005', store_code: 'ST001' });
  testCase('黑名单会员拦截', false, result);
  
  result = await request('/entry', 'POST', { member_no: 'M002', store_code: 'ST002' });
  testCase('门店权限拦截', false, result);
  
  result = await request('/entry', 'POST', { member_no: 'INVALID', store_code: 'ST001' });
  testCase('不存在会员拦截', false, result);

  console.log('\n--- 3. 体验卡核销接口测试 ---\n');
  
  result = await request('/experience-card', 'POST', { card_no: 'EXP001', store_code: 'ST001' });
  testCase('体验卡正常核销', true, result);
  
  result = await request('/experience-card', 'POST', { card_no: 'EXP001', store_code: 'ST001' });
  testCase('已使用体验卡拦截', false, result);
  
  result = await request('/experience-card', 'POST', { card_no: 'INVALID', store_code: 'ST001' });
  testCase('无效体验卡拦截', false, result);

  console.log('\n--- 4. 私教课签到接口测试 ---\n');
  
  result = await request('/personal-training', 'POST', { member_no: 'M001', store_code: 'ST001', pt_id: 1 });
  testCase('私教课正常签到', true, result);
  
  result = await request('/personal-training', 'POST', { member_no: 'M004', store_code: 'ST001' });
  testCase('无预约私教课拦截', false, result);

  console.log('\n--- 5. 团课签到接口测试 ---\n');
  
  result = await request('/group-class/checkin', 'POST', { member_no: 'M001', class_id: 1, store_code: 'ST001' });
  testCase('团课正常签到', true, result);
  
  result = await request('/group-class/checkin', 'POST', { member_no: 'M003', class_id: 1, store_code: 'ST001' });
  testCase('团课候补转正', true, result);
  
  result = await request('/group-class/checkin', 'POST', { member_no: 'M001', class_id: 1, store_code: 'ST001' });
  testCase('重复签到拦截', false, result);

  console.log('\n--- 6. 临时放行接口测试 ---\n');
  
  result = await request('/temporary-release', 'POST', {
    store_code: 'ST001',
    release_reason: '设备故障临时放行',
    operator: '前台小王',
    visitor_name: '临时访客',
    visitor_phone: '13900139000',
    valid_hours: 2
  });
  testCase('临时放行登记', true, result);
  
  let releaseId = null;
  if (result.success && result.data) {
    releaseId = result.data.release_id;
  }
  
  if (releaseId) {
    result = await request('/temporary-release/verify', 'POST', { release_id: releaseId, store_code: 'ST001' });
    testCase('临时放行核验', true, result);
    
    result = await request('/temporary-release/verify', 'POST', { release_id: releaseId, store_code: 'ST001' });
    testCase('已使用临时放行拦截', false, result);
  } else {
    console.log('❌ 临时放行核验（跳过，因为登记失败）');
    console.log('❌ 已使用临时放行拦截（跳过，因为登记失败）');
    failCount += 2;
  }

  console.log('\n--- 7. 核验日志查询接口测试 ---\n');
  
  result = await request('/logs?store_code=ST001&page=1&page_size=10', 'GET');
  testCase('查询核验日志', true, result);
  
  result = await request('/logs?store_code=ST001&result=true', 'GET');
  testCase('按结果筛选日志', true, result);
  
  result = await request('/logs?store_code=ST001&member_no=M001', 'GET');
  testCase('按会员筛选日志', true, result);

  console.log('\n--- 8. 当日客流汇总接口测试 ---\n');
  
  result = await request('/daily-traffic?store_code=ST001', 'GET');
  testCase('查询当日客流汇总', true, result);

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
}, 2000);
