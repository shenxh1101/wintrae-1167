function successResponse(res, data, message = '成功', code = 'SUCCESS') {
  return res.json({
    success: true,
    code: code,
    message: message,
    data: data,
    timestamp: new Date().toISOString()
  });
}

function errorResponse(res, message = '失败', code = 'ERROR', data = null, statusCode = 400) {
  return res.status(statusCode).json({
    success: false,
    code: code,
    message: message,
    data: data,
    timestamp: new Date().toISOString()
  });
}

function notFoundHandler(req, res) {
  return errorResponse(res, '接口不存在', 'NOT_FOUND', {
    path: req.path,
    method: req.method
  }, 404);
}

function errorHandler(err, req, res, next) {
  console.error('服务器错误:', err);
  return errorResponse(res, '服务器内部错误', 'INTERNAL_ERROR', {
    error: err.message
  }, 500);
}

function validateRequiredFields(fields) {
  return function(req, res, next) {
    const missing = [];
    for (const field of fields) {
      if (req.body[field] === undefined || req.body[field] === null || req.body[field] === '') {
        missing.push(field);
      }
    }
    if (missing.length > 0) {
      return errorResponse(res, `缺少必填字段: ${missing.join(', ')}`, 'MISSING_FIELDS', {
        missing_fields: missing
      }, 400);
    }
    next();
  };
}

module.exports = {
  successResponse,
  errorResponse,
  notFoundHandler,
  errorHandler,
  validateRequiredFields
};
