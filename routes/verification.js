const express = require('express');
const router = express.Router();
const { successResponse, errorResponse, validateRequiredFields } = require('../middleware/response');
const verificationEngine = require('../services/verificationEngine');

router.post('/identify', 
  validateRequiredFields(['identifier', 'store_code']),
  async (req, res, next) => {
    try {
      const { identifier, store_code } = req.body;
      const result = await verificationEngine.identifyMember(identifier, store_code);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.post('/entry', 
  validateRequiredFields(['member_no', 'store_code']),
  async (req, res, next) => {
    try {
      const { member_no, store_code, companion_count = 0, credential_type = 'member_no' } = req.body;
      const result = await verificationEngine.verifyMemberEntry(
        member_no, 
        store_code, 
        parseInt(companion_count) || 0, 
        credential_type
      );
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.post('/experience-card', 
  validateRequiredFields(['card_no', 'store_code']),
  async (req, res, next) => {
    try {
      const { card_no, store_code } = req.body;
      const result = await verificationEngine.verifyExperienceCard(card_no, store_code);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.post('/personal-training', 
  validateRequiredFields(['member_no', 'store_code']),
  async (req, res, next) => {
    try {
      const { member_no, store_code, pt_id } = req.body;
      const result = await verificationEngine.verifyPersonalTraining(member_no, store_code, pt_id);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.post('/group-class/checkin', 
  validateRequiredFields(['member_no', 'class_id', 'store_code']),
  async (req, res, next) => {
    try {
      const { member_no, class_id, store_code } = req.body;
      const result = await verificationEngine.verifyGroupClassCheckin(member_no, parseInt(class_id), store_code);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.post('/temporary-release', 
  validateRequiredFields(['store_code', 'release_reason', 'operator']),
  async (req, res, next) => {
    try {
      const { store_code, release_reason, operator, member_no, visitor_name, visitor_phone, valid_hours } = req.body;
      const result = await verificationEngine.registerTemporaryRelease(
        store_code,
        { member_no, visitor_name, visitor_phone, release_reason, valid_hours },
        operator
      );
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.post('/temporary-release/verify', 
  validateRequiredFields(['release_id', 'store_code']),
  async (req, res, next) => {
    try {
      const { release_id, store_code } = req.body;
      const result = await verificationEngine.verifyTemporaryRelease(parseInt(release_id), store_code);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.get('/logs', 
  async (req, res, next) => {
    try {
      const { store_code } = req.query;
      if (!store_code) {
        return errorResponse(res, '缺少门店编码', 'MISSING_STORE_CODE');
      }
      
      const filters = {
        member_no: req.query.member_no,
        start_date: req.query.start_date,
        end_date: req.query.end_date,
        verification_type: req.query.verification_type,
        result: req.query.result !== undefined ? req.query.result === 'true' : undefined,
        page: parseInt(req.query.page) || 1,
        page_size: parseInt(req.query.page_size) || 20
      };
      
      const result = await verificationEngine.getVerificationLogs(store_code, filters);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

router.get('/daily-traffic', 
  async (req, res, next) => {
    try {
      const { store_code, date } = req.query;
      if (!store_code) {
        return errorResponse(res, '缺少门店编码', 'MISSING_STORE_CODE');
      }
      
      const result = await verificationEngine.getDailyTraffic(store_code, date);
      if (result.success) {
        return successResponse(res, result.data, result.message, result.code);
      } else {
        return errorResponse(res, result.message, result.code, result.data);
      }
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
