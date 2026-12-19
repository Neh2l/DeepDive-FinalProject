const axios = require("axios");
const crypto = require("crypto");

const Order = require("../models/order.model");
const User = require("../models/user.model");
const Product = require("../models/productModel");


const verifyPaymobHmac = (obj, receivedHmac) => {

    const sourceData = obj.source_data || {};

    const values = [
        obj.amount_cents,
        obj.created_at,
        obj.currency,
        obj.error_occured,
        obj.has_parent_transaction,
        obj.id,
        obj.integration_id,
        obj.is_3d_secure,
        obj.is_auth,
        obj.is_capture,
        obj.is_refunded,
        obj.is_standalone_payment,
        obj.is_voided,
        obj.order?.id,
        obj.owner,
        obj.pending,
        sourceData.pan,
        sourceData.sub_type,
        sourceData.type,
        obj.success
    ];

    const concatenatedValues = values
        .map((value) => String(value))
        .join("");

    const calculatedHmac = crypto
        .createHmac(
            "sha512",
            process.env.PAYMOB_HMAC
        )
        .update(concatenatedValues)
        .digest("hex");

    if (!receivedHmac) {
        return false;
    }

    try {

        return crypto.timingSafeEqual(
            Buffer.from(calculatedHmac, "utf8"),
            Buffer.from(receivedHmac, "utf8")
        );

    } catch (error) {

        return false;

    }
};


const createPaymentIntention = async (req, res) => {

    try {

        const {
            orderId,
            items,
            billingData
        } = req.body;


        if (!orderId) {

            return res.status(400).json({
                message: "Order ID is required"
            });

        }


        if (
            !items ||
            !Array.isArray(items) ||
            items.length === 0
        ) {

            return res.status(400).json({
                message: "Payment items are required"
            });

        }


        if (!billingData) {

            return res.status(400).json({
                message: "Billing data is required"
            });

        }


        const order = await Order.findOne({

            _id: orderId,

            user: req.user.id

        });


        if (!order) {

            return res.status(404).json({
                message: "Order not found"
            });

        }


        if (order.paymentMethod !== "Paymob") {

            return res.status(400).json({

                message:
                    "This order is not configured for Paymob"

            });

        }


        if (order.paymentStatus === "Paid") {

            return res.status(400).json({

                message:
                    "Order has already been paid"

            });

        }


        const user = await User.findById(
            req.user.id
        );


        if (!user) {

            return res.status(404).json({

                message:
                    "User not found"

            });

        }


        const paymobItems = items.map((item) => ({

            name:
                item.name ||
                item.title ||
                "Product",

            amount:
                Math.round(
                    Number(item.amount)
                ),

            description:
                item.description ||
                item.name ||
                item.title ||
                "Product",

            quantity:
                Number(item.quantity) || 1

        }));


        const itemsTotal = paymobItems.reduce(
            (total, item) =>
                total +
                Number(item.amount) *
                Number(item.quantity),
            0
        );


        const orderTotalCents =
            Math.round(
                Number(order.total) * 100
            );


        const deliveryAmount =
            orderTotalCents - itemsTotal;


        if (deliveryAmount > 0) {

            paymobItems.push({

                name: "Delivery",

                amount: deliveryAmount,

                description: "Delivery fee",

                quantity: 1

            });

        }


        const response = await axios.post(

            "https://accept.paymob.com/v1/intention/",

            {

                amount:
                    orderTotalCents,


                currency: "EGP",


                payment_methods: [

                    Number(
                        process.env.PAYMOB_INTEGRATION_ID
                    )

                ],


                items: paymobItems,


                billing_data: {

                    apartment:
                        billingData.apartment ||
                        "NA",

                    first_name:
                        billingData.first_name ||
                        "Customer",

                    last_name:
                        billingData.last_name ||
                        "Customer",

                    street:
                        billingData.street ||
                        "NA",

                    building:
                        billingData.building ||
                        "NA",

                    phone_number:
                        billingData.phone_number,

                    city:
                        billingData.city ||
                        "Cairo",

                    country:
                        billingData.country ||
                        "EG",

                    email:
                        user.email,

                    floor:
                        billingData.floor ||
                        "NA",

                    state:
                        billingData.state ||
                        "Cairo"

                },


                special_reference:
                    String(order._id)

            },


            {

                headers: {

                    Authorization:
                        `Token ${process.env.PAYMOB_SECRET_KEY}`,

                    "Content-Type":
                        "application/json"

                }

            }

        );


        const clientSecret =
            response.data.client_secret;


        const paymobOrderId =
            response.data.intention_order_id;


        const intentionId =
            response.data.id;


        if (!clientSecret) {

            throw new Error(
                "Paymob client secret was not returned."
            );

        }


        if (!paymobOrderId) {

            throw new Error(
                "Paymob order ID was not returned."
            );

        }


        order.paymobOrderId =
            String(paymobOrderId);


        await order.save();


        const checkoutUrl =
            `https://accept.paymob.com/unifiedcheckout/?publicKey=${encodeURIComponent(
                process.env.PAYMOB_PUBLIC_KEY
            )}&clientSecret=${encodeURIComponent(
                clientSecret
            )}`;


        return res.status(201).json({

            message:
                "Payment intention created successfully",

            intentionId,

            intentionOrderId:
                paymobOrderId,

            clientSecret,

            checkoutUrl

        });


    } catch (error) {

        console.error(

            "PAYMOB ERROR:",

            error.response?.data ||
            error.message

        );


        return res.status(500).json({

            message:
                "Failed to create Paymob payment intention",

            error:
                error.response?.data ||
                error.message

        });

    }

};


const paymobWebhook = async (req, res) => {

    try {

        console.log(
            "PAYMOB WEBHOOK RECEIVED"
        );


        const { obj } = req.body;

        const receivedHmac =
            req.query.hmac;


        if (!obj) {

            console.error(
                "PAYMOB WEBHOOK: Missing obj"
            );

            return res.status(400).json({

                message:
                    "Invalid Paymob webhook"

            });

        }


        const isValidHmac =
            verifyPaymobHmac(
                obj,
                receivedHmac
            );


        if (!isValidHmac) {

            console.error(
                "PAYMOB WEBHOOK: Invalid HMAC"
            );

            return res.status(401).json({

                message:
                    "Invalid HMAC"

            });

        }


        console.log(
            "PAYMOB WEBHOOK: HMAC VERIFIED"
        );


        const paymobOrderId =
            obj.order?.id;

        const transactionId =
            obj.id;

        const success =
            obj.success;


        if (!paymobOrderId) {

            console.error(
                "PAYMOB WEBHOOK: Missing Paymob order ID"
            );

            return res.status(400).json({

                message:
                    "Paymob order ID is missing"

            });

        }


        const order = await Order.findOne({

            paymobOrderId:
                String(paymobOrderId)

        });


        if (!order) {

            console.error(

                "PAYMOB WEBHOOK: Local order not found",

                paymobOrderId

            );

            return res.status(404).json({

                message:
                    "Local order not found"

            });

        }


        order.paymobTransactionId =
            String(transactionId);


        if (success === true) {

            if (order.paymentStatus !== "Paid") {

                order.paymentStatus =
                    "Paid";


                for (const item of order.items) {

                    const updatedProduct =
                        await Product.findOneAndUpdate(

                            {

                                _id:
                                    item.product,

                                stock:
                                    {
                                        $gte:
                                            item.quantity
                                    }

                            },

                            {

                                $inc:
                                    {
                                        stock:
                                            -item.quantity
                                    }

                            },

                            {
                                new: true
                            }

                        );


                    if (!updatedProduct) {

                        console.error(

                            "PAYMOB WEBHOOK: Not enough stock",

                            item.product

                        );

                    }

                }

            }


            console.log(

                "PAYMOB PAYMENT SUCCESS:",

                order._id

            );

        }


        else {

            order.paymentStatus =
                "Failed";


            console.log(

                "PAYMOB PAYMENT FAILED:",

                order._id

            );

        }


        await order.save();


        return res.status(200).json({

            message:
                "Paymob webhook processed successfully"

        });


    } catch (error) {

        console.error(

            "PAYMOB WEBHOOK ERROR:",

            error

        );


        return res.status(500).json({

            message:
                "Paymob webhook processing failed"

        });

    }

};


module.exports = {

    createPaymentIntention,

    paymobWebhook

};