const express = require('express');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
const { createReportSchema } = require('../validators/reportValidator');
const { createReport, getMyReports } = require('../controllers/reportController');

const router = express.Router();

router.use(protect);

router.get('/mine', getMyReports);
router.post('/', validate(createReportSchema), createReport);

module.exports = router;
