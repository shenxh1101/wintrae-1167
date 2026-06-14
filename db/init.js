const dbConfig = require('../config/database');
const fs = require('fs');
const path = require('path');
const moment = require('moment');

const dbPath = path.join(__dirname, 'gym.db');

async function init() {
  const db = await dbConfig.initDatabase();
  
  await dbConfig.exec(`
    CREATE TABLE IF NOT EXISTS stores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_code VARCHAR(50) UNIQUE NOT NULL,
      store_name VARCHAR(100) NOT NULL,
      address VARCHAR(255),
      status TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_no VARCHAR(50) UNIQUE NOT NULL,
      name VARCHAR(50) NOT NULL,
      phone VARCHAR(20),
      card_type VARCHAR(50) NOT NULL,
      total_times INTEGER DEFAULT 0,
      remaining_times INTEGER DEFAULT 0,
      valid_start DATE,
      valid_end DATE,
      allowed_stores TEXT,
      time_restrictions TEXT,
      device_restrictions TEXT,
      max_companions INTEGER DEFAULT 0,
      is_blacklisted TINYINT DEFAULT 0,
      blacklist_reason VARCHAR(255),
      status TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS experience_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_no VARCHAR(50) UNIQUE NOT NULL,
      member_id INTEGER,
      store_id INTEGER,
      duration_days INTEGER DEFAULT 7,
      used TINYINT DEFAULT 0,
      used_at DATETIME,
      used_store_id INTEGER,
      valid_start DATE,
      valid_end DATE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS personal_training (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      coach_id INTEGER,
      course_name VARCHAR(100) NOT NULL,
      total_sessions INTEGER DEFAULT 0,
      remaining_sessions INTEGER DEFAULT 0,
      scheduled_at DATETIME,
      store_id INTEGER,
      checked_in TINYINT DEFAULT 0,
      checked_in_at DATETIME,
      status TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pt_checkins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pt_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      store_id INTEGER NOT NULL,
      checked_in_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS group_classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name VARCHAR(100) NOT NULL,
      coach_id INTEGER,
      store_id INTEGER NOT NULL,
      class_time DATETIME NOT NULL,
      capacity INTEGER DEFAULT 20,
      registered_count INTEGER DEFAULT 0,
      waitlist_count INTEGER DEFAULT 0,
      status TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS group_class_registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      is_waitlist TINYINT DEFAULT 0,
      checked_in TINYINT DEFAULT 0,
      checked_in_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS verification_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL,
      member_id INTEGER,
      member_no VARCHAR(50),
      verification_type VARCHAR(50) NOT NULL,
      result TINYINT NOT NULL,
      fail_reason VARCHAR(255),
      fail_code VARCHAR(50),
      is_temporary_release TINYINT DEFAULT 0,
      release_reason VARCHAR(255),
      operator VARCHAR(50),
      device_type VARCHAR(50),
      matched_rule TEXT,
      is_duplicate TINYINT DEFAULT 0,
      deducted_times INTEGER DEFAULT 0,
      extra_data TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS temporary_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL,
      member_no VARCHAR(50),
      visitor_name VARCHAR(50),
      visitor_phone VARCHAR(20),
      release_reason VARCHAR(255) NOT NULL,
      operator VARCHAR(50) NOT NULL,
      valid_hours INTEGER DEFAULT 4,
      expires_at DATETIME NOT NULL,
      used TINYINT DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_member_no ON members(member_no);
    CREATE INDEX IF NOT EXISTS idx_log_store_date ON verification_logs(store_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_log_member ON verification_logs(member_id);
  `);

  const now = moment();
  const today = now.format('YYYY-MM-DD');
  const oneYearAgo = now.clone().subtract(1, 'year').format('YYYY-MM-DD');
  const oneYearLater = now.clone().add(1, 'year').format('YYYY-MM-DD');
  const oneMonthLater = now.clone().add(1, 'month').format('YYYY-MM-DD');
  const ptTime = now.clone().add(15, 'minutes').format('YYYY-MM-DD HH:mm:ss');
  const gcTime = now.clone().add(1, 'hour').format('YYYY-MM-DD HH:mm:ss');

  const storeCount = await dbConfig.get('SELECT COUNT(*) as cnt FROM stores');
  if (storeCount.cnt === 0) {
    await dbConfig.run('INSERT INTO stores (store_code, store_name, address) VALUES (?, ?, ?)', 
      ['ST001', '朝阳门店', '北京市朝阳区朝阳门外大街1号']);
    await dbConfig.run('INSERT INTO stores (store_code, store_name, address) VALUES (?, ?, ?)', 
      ['ST002', '海淀店', '北京市海淀区中关村大街1号']);
    await dbConfig.run('INSERT INTO stores (store_code, store_name, address) VALUES (?, ?, ?)', 
      ['ST003', '国贸店', '北京市朝阳区建国门外大街1号']);
  }

  const memberCount = await dbConfig.get('SELECT COUNT(*) as cnt FROM members');
  if (memberCount.cnt === 0) {
    const memberSql = `INSERT INTO members 
      (member_no, name, phone, card_type, total_times, remaining_times, 
       valid_start, valid_end, allowed_stores, time_restrictions, device_restrictions, max_companions) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    
    await dbConfig.run(memberSql, ['M001', '张三', '13800138001', '年卡', 365, 365, 
      oneYearAgo, oneYearLater, '["ST001","ST002","ST003"]', '[]', 
      '[{"device": "gate", "allowed": true}, {"device": "kiosk", "allowed": true}, {"device": "frontdesk", "allowed": true}]', 2]);
    
    await dbConfig.run(memberSql, ['M002', '李四', '13800138002', '次卡', 50, 30, 
      oneYearAgo, oneYearLater, '["ST001"]', 
      '[{"days": [0,1,2,3,4,5,6], "start": "00:00", "end": "23:59"}]', 
      '[{"device": "gate", "allowed": true}, {"device": "kiosk", "allowed": true}, {"device": "frontdesk", "allowed": true}]', 0]);
    
    await dbConfig.run(memberSql, ['M003', '王五', '13800138003', '月卡', 30, 15, 
      today, oneMonthLater, '["ST002","ST003"]', '[]', 
      '[{"device": "gate", "allowed": false, "reason": "月卡仅限前台核验"}, {"device": "kiosk", "allowed": false, "reason": "月卡仅限前台核验"}, {"device": "frontdesk", "allowed": true}]', 1]);
    
    await dbConfig.run(memberSql, ['M004', '赵六', '13800138004', '次卡', 20, 20, 
      oneYearAgo, oneYearLater, '["ST001","ST002"]', '[]', 
      '[{"device": "gate", "allowed": true}, {"device": "kiosk", "allowed": true}, {"device": "frontdesk", "allowed": true}]', 0]);
    
    const blackSql = `INSERT INTO members 
      (member_no, name, phone, card_type, is_blacklisted, blacklist_reason, valid_start, valid_end, allowed_stores, time_restrictions, device_restrictions) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    await dbConfig.run(blackSql, ['M005', '黑名单用户', '13800138005', '年卡', 1, '欠费未缴', 
      oneYearAgo, oneYearLater, '["ST001"]', '[]', 
      '[{"device": "gate", "allowed": false}, {"device": "kiosk", "allowed": false}, {"device": "frontdesk", "allowed": false}]']);
  }

  const expCount = await dbConfig.get('SELECT COUNT(*) as cnt FROM experience_cards');
  if (expCount.cnt === 0) {
    await dbConfig.run('INSERT INTO experience_cards (card_no, store_id, valid_start, valid_end) VALUES (?, ?, ?, ?)', 
      ['EXP001', 1, today, oneMonthLater]);
    await dbConfig.run('INSERT INTO experience_cards (card_no, store_id, valid_start, valid_end) VALUES (?, ?, ?, ?)', 
      ['EXP002', 2, today, oneMonthLater]);
  }

  const ptCount = await dbConfig.get('SELECT COUNT(*) as cnt FROM personal_training');
  if (ptCount.cnt === 0) {
    const ptSql = `INSERT INTO personal_training 
      (id, member_id, course_name, total_sessions, remaining_sessions, scheduled_at, store_id) 
      VALUES (?, ?, ?, ?, ?, ?, ?)`;
    await dbConfig.run(ptSql, [1, 1, '减脂塑形课', 12, 8, ptTime, 1]);
    await dbConfig.run(ptSql, [2, 2, '力量训练课', 24, 20, ptTime, 1]);
  }

  const gcCount = await dbConfig.get('SELECT COUNT(*) as cnt FROM group_classes');
  if (gcCount.cnt === 0) {
    await dbConfig.run(`INSERT INTO group_classes 
      (id, class_name, store_id, class_time, capacity, registered_count, waitlist_count) 
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [1, '瑜伽基础班', 1, gcTime, 20, 18, 3]);
    
    await dbConfig.run(`INSERT INTO group_classes 
      (id, class_name, store_id, class_time, capacity, registered_count, waitlist_count) 
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [2, '动感单车', 1, gcTime, 25, 25, 5]);
    
    await dbConfig.run(`INSERT INTO group_class_registrations 
      (class_id, member_id, is_waitlist) VALUES (?, ?, ?)`, [1, 1, 0]);
    await dbConfig.run(`INSERT INTO group_class_registrations 
      (class_id, member_id, is_waitlist) VALUES (?, ?, ?)`, [1, 2, 0]);
    await dbConfig.run(`INSERT INTO group_class_registrations 
      (class_id, member_id, is_waitlist) VALUES (?, ?, ?)`, [1, 3, 1]);
  }

  console.log('数据库初始化完成');
}

if (require.main === module) {
  init().catch(err => {
    console.error('初始化失败:', err);
    process.exit(1);
  });
}

module.exports = init;
