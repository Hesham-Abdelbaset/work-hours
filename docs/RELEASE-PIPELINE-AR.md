# Work Hours — سياسة الإصدار الموحدة

## الحالة الحالية (Preview فقط)
- المصدر الوحيد للكود هو GitHub. الفرع الافتراضي preview يشغّل release-preview.yml: التحقق، الاختبارات، بناء APK التجريبي الموقع، نشر Worker التجريبي والتحقق من الملفات الحية.
- التطبيق التجريبي يستخدم خادم Preview مباشرة. لا ننشر نسخة بهذه الإعدادات في Google Play.
- لا حاجة إلى بناء على حاسوب المطوّر ولا إلى نسخ مشروع ثانية. مجلدات البناء تُنشأ مؤقتًا في GitHub Actions.

## الإصدار الرسمي (محمي وغير مفعّل بعد)
بعد إتمام تجهيز الإنتاج، يُنشأ الفرع release من commit مُختبر ويُحمى من التعديلات غير المراجعة. افتح Actions > Official Work Hours release (protected) واستخدم الفرع release وحدد SHA المطابق تمامًا. لا يؤدي الدفع إلى preview إلى أي نشر رسمي.

الخيارات:
- verify-only: فحص ضوابط النشر بلا مفاتيح ولا اتصالات نشر.
- web-only: نشر تغييرات الخادم/المحتوى المتوافقة مع Android الحالي فقط.
- play-internal: بناء AAB موقّع من نفس المصدر ورفعه إلى اختبار Google Play الداخلي.
- web-and-play: اختبارات المصدر والواجهات، بناء AAB وتوقيعه، تحقق النشر على Cloudflare ثم تقديم تحديث Android. يبدأ التوزيع الرسمي التدريجي بنسبة 10% بعد مراجعة المتجر. يمنع المسار تجاوز نسخة جارية أو مسودة ويطلب إكمال المراجعة السابقة. الإصدار الرسمي الأول وإعدادات المتجر يجب إتمامها ومراجعتها قبل تفعيل التوزيع التدريجي. لا يعني قبول API أن التحديث وصل للمستخدمين.

## متطلبات التفعيل
1. لا تستخدم server.url التجريبي في AAB. أكمل تكامل API / OTP / Google sign-in وCORS والجلسات من WebView المحلي، واختبر الإعداد الأولي والتبديل بين الحسابات والمزامنة على هاتف حقيقي.
2. راجع سياسة Google Play Billing: الترخيص الرقمي في التطبيق يجب أن يستخدم وسيلة دفع مسموحة؛ لا تعرض روابط Paddle داخل Android إذا كانت مخالفة. لا تغيّر الدفع في الويب التجريبي أثناء التجهيز.
3. أنشئ التطبيق com.itsheco.workhours في Play Console وأكمل ملف المتجر، التحقق، متطلبات الاختبار، Play App Signing وبيانات الخصوصية. استخدم مفتاح رفع رسميًا مختلفًا عن توقيع Preview.
4. فعّل Android Publisher API في Google Cloud، واربط حساب خدمة محدود الصلاحيات بالتطبيق في Play Console، واضبط Workload Identity Federation على المستودع وفرع release فقط وبيئات GitHub المحمية.
5. جهّز Worker الإنتاجي بملف مستقل wrangler.production.toml (غير موجود حاليًا): نطاق رسمي HTTPS، workers_dev=false، preview_urls=false، مسار custom domain، D1 الإنتاجية المراجعة، R2 الإنتاجية، LICENSE_EVENTS، إعداد الدفع الحي، assets=production-dist. لا تنشر wrangler.toml القديم ولا تستنسخ موارد Preview. يجب مراجعة الترحيلات والنسخة الاحتياطية وعدم تطبيقها تلقائيًا. تحقق من واجهة الإنتاج الأساسية قبل السماح بالإصدارات التلقائية.
6. أنشئ GitHub Environments باسم production وplay-internal. فعّل required reviewers وقيّد النشر بالفرع release؛ لا تستخدم مفاتيح preview. إبق جميع المتغيرات التالية معطلة إلى أن يتم اعتماد المتطلبات.

متغيرات البيئات:
- PRODUCTION_RELEASE_ENABLED=true فقط بعد اعتماد الإعداد الكامل.
- WEB_PRODUCTION_READY=true، PRODUCTION_ORIGIN، PRODUCTION_R2_BUCKET (بيئة production).
- ANDROID_RELEASE_READY=true، PLAY_RELEASE_ENABLED=true، PLAY_UPLOAD_CERT_SHA256، PLAY_WORKLOAD_IDENTITY_PROVIDER، PLAY_SERVICE_ACCOUNT (حسب البيئة).
- الأسرار: PLAY_UPLOAD_KEYSTORE_BASE64، PLAY_UPLOAD_STORE_PASSWORD، PLAY_UPLOAD_KEY_ALIAS، PLAY_UPLOAD_KEY_PASSWORD؛ وCLOUDFLARE_API_TOKEN وCLOUDFLARE_ACCOUNT_ID لخادم الإنتاج فقط.
لا تضع أي قيم سرية في ملفات المستودع العام أو المحادثة. يمنع السكربت تغيير معرف التطبيق، إصدار Android بversionCode مكرر، استخدام Preview أو تجاوز نشر في المراجعة. ارفع versionCode/versionName ونسخة SW مع كل إصدار يلزم ذلك.

## حدود التحديث المباشر
تغييرات الخادم والمحتوى المتوافق تصل عند الاتصال بالخادم. تغييرات الواجهة المضمّنة في AAB والمكونات الأصلية تحتاج إصدار متجر جديد. لا نستخدم تحديثًا ذاتيًا لملف APK أو كود Android من خارج Google Play. لا يمكن ضمان وقت التوزيع، ويجب أن يكون الخادم متوافقًا مع الإصدارات السابقة خلال التوزيع التدريجي. نجاح نشر الويب مستقل عن قبول المتجر؛ إذا فشل رفع Android بعد نشر الويب، لا تعتبر الإصدار الموحد ناجحًا وأصلح الخطأ قبل إعادة المحاولة.

مراجع رسمية:
- https://support.google.com/googleplay/android-developer/answer/9859350
- https://support.google.com/googleplay/android-developer/answer/16559646
- https://support.google.com/googleplay/android-developer/answer/10281818
- https://developer.android.com/studio/publish/app-signing
- https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/upload
