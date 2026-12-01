using System;
using System.Collections.Generic;

namespace GoldenCornOrder.Models
{
    public class Order
    {
        public int Id { get; set; }
        public string OrderNumber { get; set; } = string.Empty;
        
        public string CustomerName { get; set; } = string.Empty;
        public string CustomerPhone { get; set; } = string.Empty;
        
        public string DiningType { get; set; } = "Takeout"; // Takeout, DineIn
        public string? TableNumber { get; set; }
        
        public string? PickupTime { get; set; }
        public string? CustomerNote { get; set; }
        public string? KitchenNote { get; set; }
        
        public string PaymentMethod { get; set; } = "Cash"; // Cash, LinePay, BankTransfer
        public string PaymentStatus { get; set; } = "Unpaid"; // Unpaid, Paid, PendingVerification
        public string? TransferLast5 { get; set; } // 轉帳後五碼
        
        public decimal TotalAmount { get; set; }
        public string OrderStatus { get; set; } = "Pending"; // Pending, Preparing, Ready, Completed, Cancelled

        // 光貿電子發票 (Amego) 欄位
        public string? CarrierId { get; set; }           // 手機條碼載具 (例: /ABC+123)
        public string? BuyerTaxId { get; set; }          // 買方統一編號 (8碼)
        public string? BuyerTitle { get; set; }          // 買方公司抬頭
        public string? InvoiceStatus { get; set; }       // None, Issued, Voided, Failed
        public string? InvoiceNumber { get; set; }       // 發票號碼 (例: HZ60042005)
        public string? InvoiceRandomNumber { get; set; } // 4碼隨機碼
        public string? InvoiceBarcode { get; set; }      // 一維條碼資料
        public string? InvoiceQrLeft { get; set; }       // 左側 QR Code 資料
        public string? InvoiceQrRight { get; set; }      // 右側 QR Code 資料
        public DateTime? InvoiceIssuedAt { get; set; }   // 開立時間
        public string? InvoiceError { get; set; }        // 開立失敗訊息

        public DateTime CreatedAt { get; set; } = DateTime.Now;
        public DateTime? UpdatedAt { get; set; }
        
        public List<OrderItem> Items { get; set; } = new();
    }
}
