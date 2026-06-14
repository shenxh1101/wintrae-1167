const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { initDatabase } = require('./config/database');
const initDbScript = require('./db/init');

const { notFoundHandler, errorHandler } = require('./middleware/response');
const verificationRoutes = require('./routes/verification');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get('/health', (req, res) => {
  res.json({
    success: true,
    code: 'SUCCESS',
    message: '服务运行正常',
    data: {
      service: 'gym-verification-service',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      uptime: process.uptime() + 's'
    }
  });
});

app.use('/api/v1/verification', verificationRoutes);

app.get('/api/v1/docs', (req, res) => {
  res.json({
    success: true,
    code: 'SUCCESS',
    message: 'API文档',
    data: {
      base_url: '/api/v1/verification',
      endpoints: [
        {
          method: 'POST',
          path: '/identify',
          description: '会员识别',
          params: ['identifier', 'store_code', 'device_type'],
          response: '会员基本信息及卡状态'
        },
        {
          method: 'POST',
          path: '/entry',
          description: '入场校验（含次数扣减、时段限制、黑名单、门店权限、多人同行）',
          params: ['member_no', 'store_code', 'companion_count', 'credential_type', 'device_type'],
          response: '核验结果及入场信息，含命中规则'
        },
        {
          method: 'POST',
          path: '/experience-card',
          description: '体验卡核销',
          params: ['card_no', 'store_code', 'device_type'],
          response: '核销结果，含命中规则'
        },
        {
          method: 'POST',
          path: '/personal-training',
          description: '私教课签到（防重复签到）',
          params: ['member_no', 'store_code', 'pt_id', 'device_type'],
          response: '签到结果，含命中规则'
        },
        {
          method: 'POST',
          path: '/group-class/checkin',
          description: '团课签到（含候补转正、防重复）',
          params: ['member_no', 'class_id', 'store_code', 'device_type'],
          response: '签到结果，含命中规则'
        },
        {
          method: 'POST',
          path: '/temporary-release',
          description: '临时放行登记',
          params: ['store_code', 'release_reason', 'operator', 'member_no', 'visitor_name', 'visitor_phone', 'valid_hours', 'device_type'],
          response: '放行凭证'
        },
        {
          method: 'POST',
          path: '/temporary-release/verify',
          description: '临时放行核验',
          params: ['release_id', 'store_code', 'device_type'],
          response: '核验结果，含命中规则'
        },
        {
          method: 'POST',
          path: '/batch',
          description: '批量核验（支持多种核验类型混合）',
          params: ['store_code', 'items[]', 'device_type', 'operator'],
          response: '批量核验结果，含每个人的结果、失败原因、扣次'
        },
        {
          method: 'GET',
          path: '/member-daily-view',
          description: '会员当日到店视图（完整轨迹）',
          params: ['member_no', 'store_code', 'date'],
          response: '会员当日所有核验、扣次、签到、临时放行记录'
        },
        {
          method: 'GET',
          path: '/logs',
          description: '核验日志查询（含失败码、设备类型、命中规则）',
          params: ['store_code', 'member_no', 'start_date', 'end_date', 'verification_type', 'result', 'page', 'page_size'],
          response: '日志列表及分页信息'
        },
        {
          method: 'GET',
          path: '/daily-traffic',
          description: '当日客流汇总（含失败场景统计）',
          params: ['store_code', 'date'],
          response: '客流统计数据'
        }
      ],
      device_types: ['gate: 闸机', 'kiosk: 自助机', 'frontdesk: 前台人工']
    }
  });
});

app.use(notFoundHandler);
app.use(errorHandler);

async function startServer() {
  try {
    const dbPath = path.join(__dirname, 'db', 'gym.db');
    if (!fs.existsSync(dbPath)) {
      console.log('数据库不存在，正在初始化...');
      await initDbScript();
    } else {
      await initDatabase();
      console.log('数据库连接成功');
    }
    
    app.listen(PORT, () => {
      console.log(`
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║   连锁健身房会员核验系统后端服务                          ║
║                                                           ║
║   服务已启动，监听端口: ${PORT}                             ║
║                                                           ║
║   健康检查: http://localhost:${PORT}/health                  ║
║   API文档:  http://localhost:${PORT}/api/v1/docs             ║
║                                                           ║
║   基础路径: /api/v1/verification                           ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
      `);
    });
  } catch (err) {
    console.error('服务启动失败:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = app;
