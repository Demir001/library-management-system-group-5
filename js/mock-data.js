/**
 * Fallback Seed Dataset — Exact 1:1 mirror of `database.sql`
 * Used only if `index.html` is opened directly via `file://` without `node server.js`.
 */

(function initMockSeed(global) {
  const INITIAL_DB = {
    CATEGORY: [
      {
        Category_ID: 1,
        Category_Name: 'İş Dünyası ve Satış',
        Description: 'Satış stratejileri, pazarlama ve iş hayatı üzerine eserler'
      },
      {
        Category_ID: 2,
        Category_Name: 'Bilgisayar Bilimleri',
        Description: 'Veritabanı, algoritma ve yazılım mühendisliği kitapları'
      },
      {
        Category_ID: 3,
        Category_Name: 'Çağdaş Türk Edebiyatı',
        Description: 'Modern dönem Türk yazarlarının roman ve öyküleri'
      }
    ],

    PUBLISHER: [
      {
        Publisher_ID: 1,
        Publisher_Name: 'Batıkent Akademi Yayınları',
        Address: 'Başkent Bulvarı No:142 Batıkent, Yenimahalle/Ankara',
        Contact_Email: 'iletisim@batikentakademi.com.tr'
      },
      {
        Publisher_ID: 2,
        Publisher_Name: 'Kızılay Kültür Yayınları',
        Address: 'Atatürk Bulvarı No:85 Kızılay, Çankaya/Ankara',
        Contact_Email: 'info@kizilaykultur.com.tr'
      },
      {
        Publisher_ID: 3,
        Publisher_Name: 'ODTÜ Geliştirme Vakfı Yayıncılık',
        Address: 'Üniversiteler Mah. Dumlupınar Bulvarı No:1 Çankaya/Ankara',
        Contact_Email: 'yayin@odtugv.com.tr'
      }
    ],

    AUTHOR: [
      { Author_ID: 1, First_Name: 'Emirhan Yiğit', Last_Name: 'Aydil', Nationality: 'Türk', Birth_Year: 1998 },
      { Author_ID: 2, First_Name: 'Abraham', Last_Name: 'Silberschatz', Nationality: 'Amerikan', Birth_Year: 1952 },
      { Author_ID: 3, First_Name: 'Ahmet Hamdi', Last_Name: 'Tanpınar', Nationality: 'Türk', Birth_Year: 1901 }
    ],

    BOOK: [
      { Book_ID: 1, Category_ID: 1, Publisher_ID: 1, Title: 'Satış ve Yatış', Publication_Year: 2025, ISBN: '978-6057123456' },
      { Book_ID: 2, Category_ID: 2, Publisher_ID: 3, Title: 'Database System Concepts', Publication_Year: 2019, ISBN: '978-0078022159' },
      { Book_ID: 3, Category_ID: 3, Publisher_ID: 2, Title: 'Saatleri Ayarlama Enstitüsü', Publication_Year: 2017, ISBN: '978-9759955762' }
    ],

    BOOK_AUTHOR: [
      { Book_ID: 1, Author_ID: 1 },
      { Book_ID: 2, Author_ID: 2 },
      { Book_ID: 3, Author_ID: 3 }
    ],

    BOOK_COPY: [
      { Copy_ID: 1, Book_ID: 1, Barcode: 'ANK-BTK-101', Copy_Status: 'Available' },
      { Copy_ID: 2, Book_ID: 2, Barcode: 'ANK-BTK-102', Copy_Status: 'Borrowed' },
      { Copy_ID: 3, Book_ID: 3, Barcode: 'ANK-BTK-103', Copy_Status: 'Available' }
    ],

    MEMBER: [
      { Member_ID: 1, First_Name: 'Demir', Last_Name: 'Özdemir', Email: 'demir.ozdemir@ankara.edu.tr', Phone: '05321110606', Registration_Date: '2025-09-15', Membership_Status: 'Active' },
      { Member_ID: 2, First_Name: 'Altay', Last_Name: 'Alan', Email: 'altay.alan@ankara.edu.tr', Phone: '05332220606', Registration_Date: '2025-10-02', Membership_Status: 'Active' },
      { Member_ID: 3, First_Name: 'Ceren Işıl', Last_Name: 'Ceylan', Email: 'ceren.ceylan@ankara.edu.tr', Phone: '05343330606', Registration_Date: '2025-10-18', Membership_Status: 'Active' },
      { Member_ID: 4, First_Name: 'Senanur Azra', Last_Name: 'Üstündağ', Email: 'senanur.ustundag@ankara.edu.tr', Phone: '05354440606', Registration_Date: '2025-11-05', Membership_Status: 'Active' }
    ],

    EMPLOYEE: [
      { Employee_ID: 1, First_Name: 'Bora', Last_Name: 'Kılıç', Position: 'Batıkent Şube Sorumlusu', Hire_Date: '2022-04-12', Email: 'bora.kilic@ankarakutuphane.gov.tr' },
      { Employee_ID: 2, First_Name: 'Zeynep', Last_Name: 'Arslan', Position: 'Kütüphane Görevlisi', Hire_Date: '2023-08-21', Email: 'zeynep.arslan@ankarakutuphane.gov.tr' },
      { Employee_ID: 3, First_Name: 'Mert', Last_Name: 'Yıldırım', Position: 'Arşiv Uzmanı', Hire_Date: '2021-11-03', Email: 'mert.yildirim@ankarakutuphane.gov.tr' }
    ],

    LOAN: [
      { Loan_ID: 1, Member_ID: 1, Copy_ID: 1, Employee_ID: 1, Borrow_Date: '2026-10-01', Due_Date: '2026-10-15', Return_Date: '2026-10-12' },
      { Loan_ID: 2, Member_ID: 2, Copy_ID: 2, Employee_ID: 1, Borrow_Date: '2026-11-01', Due_Date: '2026-11-15', Return_Date: null },
      { Loan_ID: 3, Member_ID: 3, Copy_ID: 3, Employee_ID: 2, Borrow_Date: '2026-09-10', Due_Date: '2026-09-24', Return_Date: '2026-09-29' },
      { Loan_ID: 4, Member_ID: 1, Copy_ID: 1, Employee_ID: 1, Borrow_Date: '2026-10-01', Due_Date: '2026-10-15', Return_Date: '2026-10-12' },
      { Loan_ID: 5, Member_ID: 2, Copy_ID: 2, Employee_ID: 1, Borrow_Date: '2026-11-01', Due_Date: '2026-11-15', Return_Date: null },
      { Loan_ID: 6, Member_ID: 3, Copy_ID: 3, Employee_ID: 2, Borrow_Date: '2026-09-10', Due_Date: '2026-09-24', Return_Date: '2026-09-29' }
    ],

    FINE: [
      { Fine_ID: 1, Loan_ID: 1, Fine_Amount: 0.00, Payment_Status: 'No Fine', Payment_Date: null },
      { Fine_ID: 2, Loan_ID: 2, Fine_Amount: 25.00, Payment_Status: 'Unpaid', Payment_Date: null },
      { Fine_ID: 3, Loan_ID: 3, Fine_Amount: 25.00, Payment_Status: 'Paid', Payment_Date: '2026-09-29' }
    ]
  };

  global.MOCK_SEED_DATA = INITIAL_DB;
})(window);
