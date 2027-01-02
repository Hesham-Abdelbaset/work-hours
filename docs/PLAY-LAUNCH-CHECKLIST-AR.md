# تجهيز Work Hours للإصدار الرسمي — مسودة مراجعة

المرجع المختبر: Preview V268، commit 88abce65e4d89af48ee1c44cc15e8d47bfc3a5bd. أكد المطوّر ظهور الإعلانات الاختبارية على هاتفه. الفرع التحضيري لا ينشر شيئًا وليس فرع release.

## اختيارات المالك (2 يناير 2027)
- النطاق الرسمي: https://workhours.itsheco.com؛ لا تستخدمه أثناء اختبار Preview.
- Google Play Console لم يُنشأ بعد.
- استمرار التجربة 7 أيام، ثم ترخيص مدى الحياة عبر Google Play Billing. السعر المرجعي السابق 5.99 USD؛ اعتماد السعر النهائي في Play Console بعد ضبط الضرائب والأسعار المحلية.
- الإعلانات موجودة في النسخة المجانية والمدفوعة: 3 بانرات في السجلات وإعلانان بينيان للحفظ والطباعة.

## الجاهز في الفرع التحضيري
- app-ads.txt مشتق من معرّف الناشر الذي أعطاه المالك؛ طابق محتواه مع الشفرة المعروضة في AdMob قبل النشر.
- /delete-account/ مسار ويب لطلب حذف حساب Work Hours من دون تثبيت APK؛ يشرح الحذف الفعلي والتحقق بالبريد ومسار طلب دعم إذا تعذّر الدخول.
- docs/play-store-listing.json نص المتجر الأساسي لثلاث لغات، حد الاسم 30 والوصف المختصر 80.
- wrangler.production.toml.example قالب غير صالح للنشر قبل مراجعة الموارد؛ لا تغيّر متغيرات التفعيل.
- targetSdkVersion محدد صراحة في Gradle من android/variables.gradle (37). يلزم بناء وفحص حزمة الإصدار الفعلية واختبارها على جهاز.

## 1 — حساب Google Play
- سجّل في https://play.google.com/console/signup. رسم التسجيل مرة واحدة 25 USD. Personal إذا النشر فردي؛ Organization فقط إذا كان للمالك كيان مؤهل وموثق.
- أكمل التحقق من الهوية والبيانات وجهة الاتصال والجهاز باستخدام Play Console. لا تشارك وثائق الهوية أو بيانات البطاقة أو رموز التحقق أو مفاتيح النشر في المحادثة.
- أنشئ التطبيق Work Hours، Android، package com.itsheco.workhours. القائمة مجانية التنزيل، مع مشتريات داخل التطبيق وإعلانات.
- حساب Personal الجديد يحتاج اختبارًا مغلقًا لـ12 مختبرًا منضمين باستمرار لمدة 14 يومًا على الأقل قبل طلب الوصول إلى Production؛ اختبار Internal لا يغني عن ذلك.
- فعّل Play App Signing، واحفظ مفتاح الرفع الرسمي في إعدادات GitHub المحمية، منفصلًا عن مفتاح Preview. استخرج SHA-1/SHA-256 لمفتاح توقيع التطبيق في المتجر لإعداد OAuth Android.

## 2 — الخادم الرسمي
- جهّز Cloudflare Worker مستقلًّا على النطاق المعتمد، مع D1 الإنتاجية المراجعة، R2 مستقل، Durable Object ونسخ احتياطية مشفرة. لا تنقل اختبارات Preview أو حسابات/بيانات المستخدمين تلقائيًا إلى الإنتاج.
- راجع الترحيلات ومفاتيح توقيع الترخيص والتشفير وResend وجلسات الحساب وتذكيرات الإنتاج. لا تضع الأسرار في GitHub source.
- جهّز Paddle live للويب إذا بقيت عمليات شراء الويب مفعّلة. لا تعرض Paddle كمسار شراء داخل تطبيق Google Play.
- لا تنشئ wrangler.production.toml الفعلي أو تفعّل WEB_PRODUCTION_READY قبل فحص الموارد والنطاق. القالب الحالي يحمل placeholders متعمدة.
- انشر /app-ads.txt و/privacy/ و/delete-account/ على النطاق الرسمي فقط بعد المراجعة. استخدم النطاق في Store listing contact details، ثم اطلب التحقق في AdMob. ظهور إعلانات حقيقية بكاملها ينتظر موافقة AdMob.

## 3 — هندسة Android وGoogle Play Billing (مطلوبة قبل AAB النهائي)
- حاليًا capacitor.config.ts يستخدم server.url التجريبي، والـAPI تعمل relative same-origin مع cookies. لا يكفي حذف الرابط؛ يجب توصيل الواجهة المضمّنة إلى HTTPS API الرسمي بأمان وتثبيت جلسات HttpOnly، ومنع أي طلب إنتاجي إلى Preview، وإزالة ترحيل جلسات Preview من نسخة المتجر. اختبر OTP/Google وتبديل الحساب والحفظ والطباعة والتزامن على الهاتف الحقيقي.
- المنتج المقترح لمرة واحدة غير قابل للاستهلاك: work_hours_lifetime. أنشئه في Play Console واضبط السعر المحلي، ولا تُنشئ اشتراكًا متكررًا.
- اربط Google Play Billing Library بالإصدار المناسب وقت الإطلاق. اعرض السعر المحلي الذي يعيده Google Play؛ افتح نافذة الشراء الرسمية فقط. أزل Checkout Paddle وروابط الدفع الخارجي من تطبيق Play، ولا تغيّر شراء الويب التجريبي.
- نفّذ endpoint على الخادم محدود الصلاحيات: تحقق من purchase token عبر Android Publisher API (package/product/state)، اربط عملية الشراء بالحساب الموثّق باستخدام معرف غير مباشر، امنع إعادة استخدام token بين الحسابات، ولا تمنح ترخيصًا قبل تحقق Google من PURCHASED. امنح الترخيص بأسلوب idempotent ثم acknowledge وفق شروط Google Play؛ لا تستهلك الترخيص مدى الحياة. استعد المشتريات السابقة وتحقق من حالات pending/cancelled/refunded واسترجاع الاستحقاق عند إلغاء العملية.
- جهّز Play Developer API / service account أو اعتماد قصير الأجل محمي، وRTDN/سحب الاستحقاق عند الحاجة. لا تحفظ service account key في التطبيق.
- حافظ على استحقاقات تراخيص الويب السابقة المرتبطة بالحساب ولا تفرض شراءً مكررًا دون تحقق. اختبر الشراء والتجربة واستعادة الترخيص عبر حسابات license testing في متجر Play.
- لا تُعد مراجعة Billing مكتملة قبل اختبار شراء واستعادة وإلغاء فعلي في المسار الاختباري.

## 4 — بيانات المتجر والإعلانات
- استخدم docs/play-store-listing.json كمسودة؛ راجع النص بعد إتمام Billing.
- جهّز أيقونة المتجر 512×512، Feature Graphic 1024×500، وصور شاشة حقيقية من الإصدار المعتمد؛ لا تدّع وظائف غير مختبرة.
- أجب عن Contains ads = Yes / Advertising ID وفق الحزمة النهائية. أكمل IARC، Target audience (تطبيق عام لإدارة العمل، ليس موجهًا للأطفال)، Content declarations، وApp access with instructions للمراجع عبر حساب اختبار أو مسار دخول آمن؛ لا تكشف حساب المالك.
- Data Safety مسودة: البريد ومعرّف الحساب واسم العامل؛ بيانات العمل والمدخلات/الملاحظات والأجر ومعلومات مالية مرتبطة به؛ معرّف الجهاز وحالة الترخيص وعمليات الشراء؛ بيانات التذكير إذا شُغّل. تُنقل البيانات عبر HTTPS وتُحفظ النسخة السحابية مشفرة. راجع التصنيفات بدقة في النموذج الرسمي والكود النهائي.
- Google Mobile Ads SDK 25.6.0 يجمع ويشارك عنوان IP (قد يستنتج الموقع التقريبي)، تفاعلات التطبيق، بيانات التشخيص ومعرفات الأجهزة/الحسابات لأغراض الإعلان والتحليلات ومنع الاحتيال. راجع إفصاحات Google وUMP وباقي SDKs وقت النشر. لا تُرسل سجلات الأجر عمدًا إلى مزود الإعلان.
- راجع روابط الخصوصية وحذف الحساب المنشورة فعليًا، وضبط رسائل UMP في Privacy & messaging داخل AdMob، ومعرفات الإعلان الخمسة الحقيقية في release. Debug وPreview تبقى Test Ads.
- بعد الإعداد، ابنِ AAB موقّعًا من commit مثبت مع حماية versionCode، target SDK وأذونات و16KB page-size requirements حيث تنطبق. ابدأ بالاختبار الداخلي/المغلق قبل أول Production.

## موانع النشر الحالية
- حساب Play غير منشأ؛ لا توجد موافقة أو مفتاح رفع/منتج/اعتماد API مؤكد.
- اتصال Android المضمّن بالخادم الرسمي والترخيص Google Play Billing غير مكتملين.
- موارد الإنتاج/Nطاق الفعلي وPaddle live غير موثقة؛ لا نشر رسمي ولا تغيير Preview.
- Privacy & messaging، Data Safety وملف المتجر واختبار المشتريات والنشر الأول تحتاج مراجعة.

## المراجع الرسمية
- https://support.google.com/googleplay/android-developer/answer/6112435
- https://support.google.com/googleplay/android-developer/answer/14151465
- https://support.google.com/googleplay/android-developer/answer/10281818
- https://support.google.com/googleplay/android-developer/answer/13327111
- https://support.google.com/admob/answer/9363762
- https://support.google.com/admob/answer/14538460
- https://developers.google.com/admob/android/privacy/play-data-disclosure
- https://developer.android.com/google/play/billing/integrate
