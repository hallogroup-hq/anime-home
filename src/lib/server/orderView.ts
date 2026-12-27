import { MerchOrder } from '@/types';

/** Data pesanan yang aman dikirim ke pembeli, tanpa modal, profit, supplier, dan bukti transfer. */
export function toCustomerOrder(order: MerchOrder) {
  return {
    id: order.id,
    merchId: order.merchId,
    merchName: order.merchName,
    merchImage: order.merchImage,
    animeTitle: order.animeTitle,
    customerName: order.customerName,
    customerContact: order.customerContact,
    shippingAddress: order.shippingAddress,
    city: order.city,
    selectedVariant: order.selectedVariant,
    quantity: order.quantity,
    totalAmount: order.totalAmount,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    shippingStatus: order.shippingStatus,
    trackingNumber: order.trackingNumber,
    createdAt: order.createdAt,
  };
}
