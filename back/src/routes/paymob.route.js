const express = require("express");

const {
    createPaymentIntention,
    paymobWebhook
} = require("../controllers/paymob.controller");

const authMiddleware = require("../middlewares/auth.middleware");

const router = express.Router();


router.post(
    "/create-intention",
    authMiddleware,
    createPaymentIntention
);


router.post(
    "/webhook",
    paymobWebhook
);


module.exports = router;