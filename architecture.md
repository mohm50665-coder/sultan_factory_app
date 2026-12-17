# معمارية النسخة الجديدة

الإبقاء على Expo Router / React Native / TypeScript + Express/tRPC + MySQL/Drizzle الحالي. واجهة عربية تشغيلية بلون أخضر داكن #123D32، خلفية #F4F6F4، تمييز ذهبي هادئ #B8944D. بطاقات محتوى لا ارتفاعات زخرفية؛ عناوين قصيرة وأزرار 44px، مسافات 8/12/16، RTL. لا صور زخرفية جديدة.

## التقسيم

- shared/operations-model.ts: عقد البيانات المشترك (OpState, OpRecord, OpEvent, OpMovement, OpCommand, OpSnapshot).
- shared/operations-engine.ts: محرك انتقالات نقي وموثّق وصلاحيات، اختبارات دون اتصال بالبيانات الحية.
- server/operations-repository.ts: جداول مستقلة للنطاق الجديد op_*، معاملة وقفل نطاق لمنع التزامن المزدوج، مستندات JSON ذات نوع وإصدار وأحداث وحركات مستقلّة. لا تغيير أو حذف لأي جدول قديم.
- server/operations-router.ts: operations.snapshot / operations.command / operations.summary، جميعها محمية. Snapshot يعيد السجلات المخوّل بها فقط ومجموعة الموظفين النشطين بدون أسرار. command يتحقق من الإدخال والصلاحية والإصدار والمفتاح.
- lib/operations-client.tsx: useOperations hook، تحديث Snapshot بعد الأمر، خطأ ظاهر وعدم إظهار فشل تحميل كصفر.
- components/operations-ui.tsx: Page, Card, Field, Button, Select, Quantity, Attachments, Signature، لغة عربية وأحجام متجاوبة، طباعة آمنة.
- components/operations-production.tsx: OrdersPanel, ProductionPanel, StagesPanel.
- components/operations-commercial.tsx: PlanningPanel, SalesPanel, ReturnsPanel.
- shared/operations-reports.ts + components/operations-reports.tsx: التقارير والمؤشرات والطباعة.
- app/(tabs)/index.tsx: لوحة الوحدات الثمانية فقط.
- app/operations/[module].tsx: شاشة الوحدة حسب الصلاحية. حجب المسارات القديمة من الواجهة الجديدة؛ إدارة الحسابات والتسجيل/الخروج محفوظة.

## عقد frontend/backend

shared/api-origin.ts يحدد API للويب: مضيفا8328 و8081 على نطاقmanus.computer يتحولان إلى3000 داخل البيئة نفسها فقط، وlocalhost على منفذي الواجهة يتحول إلى3000. النشر والاختبارات المعزولة ذات منفذ مستقل تبقىsame-origin. constants/oauth.ts يستعمله لجميع العملاء؛ إعدادAPI_BASE_URL وخيار الجوال السابق لا يتغيران. لا fallback عشوائي إلى بيئة أخرى عند فشل الطلب. التشخيص الفعلي أثبت404 text/plain «Not found» من مسارauth.login على8328 و8081 مقابل400 JSON صحيح منAPI3000 بإدخال فارغ.

lib/api-response.ts يرفض الردود غيرJSON أو المشوهة أوHTTP غير الناجح دون خطأRPC منظم، ولا يعرض محتوىHTML أو تفاصيل البوابة. يستعمله الدخول والعمليات والتقارير والمرفقات. مهلة الدخول12ثانية تشمل قراءة جسم الرد؛ غلاف نجاح ناقص يرفض صراحة، والخطأ المنظم الحقيقي محفوظ. scripts/operations-preview-login-smoke.py يفتح المعاينة الفعلية ويعزل جميع طلبات/api عن المصنع بتحويلها إلى خادم اختبار حقيقي، ويثبت عنوانAPI الصحيح والخطأ404 ورفض كلمة مرور خاطئة ثم الدخول والوحدات وsnapshot. هذه ليست تجربة دخول الحساب الحقيقي على قاعدة المصنع ولا تحققًا من النشر أوnative.

جميع commands تحمل key فريدًا وإصدار version عند تعديل id. snapshot يعيد state + staff + permissions + serverTime. بيانات المستندات:

production_order: name,size,color,pairs,type,orderKind (product/sample),instructions,source (warehouse/representative/custom), customer {name,phone,commercialName,registration,taxNumber,email,responsible}, dueAt,durationHours,signature,attachments,planId?,salesOrderId?. حفظ الواجهة يستخدمorder.submit: حفظ وتحويل إلى مدير إنتاج فعلي مفعّل ضمن معاملة وإصدار وحدث واحد؛ يبقىorder.save/order.send للتوافق والإرسال الموثق السابق. يمرر المستودع productionReceiverId للمحرك خارج نص الأمر، فلا تتغير بصمة_command عند تعيين المستلم تلقائيًا ولا تتكرر النسخة بعد إعادة المحاولة. تعاد التعديلات بإرسال واحد وتُرفض بعد آثار الإنتاج أو الصرف.

yarn_request: lines [{name,number,color,grams,issuedGrams}],signature,attachments,productionOrderId?, receivedAt?. actions yarn.save / yarn.send / yarn.issue (lines with issuedGrams, mode full/partial, signature) / yarn.receive. purchase_request ينشأ للنواقص آليًا.

أوامر الإنتاج المرسلة تظهر في صندوق«عهدة الإنتاج والمواد الخام» بنفس الهوية والتفاصيل والتوقيع والمرفقات؛ لا تُنشأ عهدة خيوط ذات كميات مفترضة. OrderDetails عرض مشترك في الصندوق وعند التنفيذ. يطلب مدير الإنتاج مواد خام اختياريًا مع تحديدproductionOrderId مسبقًا، أو يفتح/operations/production?orderId=... لبدء إنتاج مباشر بنفس الأمر دونyarnRequestId. ينتقل نوع المنتج أو العينة وتعليماته إلى الدفعة من الأمر على الخادم، لا من بيانات عميل قابلة للتزوير. مفتاح المسار يفتح تبويب التشغيل ونموذج البدء مع الأمر المحدد. شبكة الرئيسية تستخدمdirection RTL معflexDirection row لمنع العكس المزدوج تحت جذر الويبdir=rtl؛ ترتيب الوحدات وصلاحياتها لم يتغيرا.

machine/shift: name. actions machine.save / shift.save (admin/production manager).

الدليل المرجعي محفوظ مستقلًا عن التشغيل: shared/operations-directory.ts يضم القوائم الحقيقية السابقة23ماكينة و3ورديات من الواجهات المؤرشفة، لا أسماء تجريبية. restoreOperationsDirectory إجراء صريح للأدمن فقط تحت قفلop_meta ومعاملة واحدة؛ يستخدمapplyCommand وpersist الحاليين لتوليد معرفات صالحة وأحداث موثقة. يتخطى الأسماء الموجودة ومفاتيح الترحيل السابقة ويحفظ أي تعديل لاحق للاسم. scripts/operations-restore-directory.ts يفحص افتراضيًا، ولا يكتب إلا بـ--apply. لا يعمل عند قراءةsnapshot أو بدء الخادم، ولا يغيّرusers أو الجداول السابقة أو الحركات. جدولmachines وcustodySettings المرجعيان القديمان كانا بلا صفوف عند الفحص؛ لا تُختلق أوقات دوام من سجلاتproduction. حسابات الموظفين25 وأسماؤهم وأقسامهم وأدوارهم محفوظة فيusers نفسه، وتقرأها إدارة المستخدمين؛ لا نسخ لحسابات أو كلمات مرور جديدة.

batch: machineId,shiftId,orderId,planId?,yarnRequestId?,name,size,color,type,image?,components [{name,grams}],firstPairs,secondPairs,needles,yarnUsedGrams,wasteGrams,receiverId,signature,attachments,startedAt,endedAt,barcode. actions batch.start / batch.finish / batch.send. batch.start يسجل زمن البداية تلقائيًا؛ batch.finish الزمن النهائي وبيانات الكميات؛ batch.send إلى الروسو.

stage: batchId,stage (rosso/qalb/antislip/kawiya/inspection/packing/storage),barcode,name,size,color,type,image,firstPairs,secondPairs,receivedAt,deliveredFirstPairs,deliveredSecondPairs,damagedPairs,convertedPairs,remainingFirstPairs,remainingSecondPairs. actions stage.receive / stage.deliver {firstPairs,secondPairs,damagedFirstPairs,damagedSecondPairs,convertPairs,receiverId,signature}. التخزين: label.create {packPairs:12|6|3,price,grade:first|second}; stock.transfer {signature,labelsAttached:true}; label.print لا حركة مخزون. الملصقات تحمل barcode وقيمة packPairs.

sales_order: customer {name,phone},lines [{name,size,color,barcode,grade,pairs,deliveredPairs}],signature,attachments,approvedAt,dueAt,reason. actions sales.save / sales.send / sales.approve / sales.reject {reason,signature} / sales.deliver {lines[{index,pairs}],mode:full|partial,invoiceNumber,invoiceDate,amount,signature}. invoice ينشأ مع الفاتورة. sales.toProduction {index,pairs,dueAt,type}.

collection: customer {name,phone},amount,method (network/transfer/receipt),attachments,signature. action collection.save.

return: customer {name,phone},name,size,color,barcode,grade,pairs,reason,saleId?,invoiceNumber,invoiceDate,amount,signature. actions return.save / return.send / return.receive {invoiceNumber,invoiceDate,amount,signature} / return.reject {reason,signature}.

goal: goalType (production/sales/collection/custom),name,size,color,customer?,target,assigneeId,startDate,endDate,signature,managerSignature. action goal.save. المتحقق مشتق من records/movements الفعلية خلال الفترة وبالمسؤول والرابط.

التوقيع: data URL صورة PNG/JPEG أو رسم؛ محرك الأحداث يحفظ snapshot للمستند مع الموقّع ووقت الخادم. المرفقات images/PDF تحفظ خاصة في نطاق مخوّل. الأسعار والمبالغ حقول لازمة فقط للفواتير، لا لأمر الإنتاج ولا طلب العميل الابتدائي.

## الأرشيف والنسخ

لا مسح للجداول القديمة؛ تبقى نسخة قراءة قابلة لاسترجاع النطاق السابق. النسخ المشفر خارج Git والتطبيق؛ ملف البيانات مع مخطط DDL وتحقّق SHA256 والاستعادة دون overwrite تلقائي. جميع اختبارات الكتابة على قاعدة معزولة فقط. النشر منفصل عن حفظ نسخة المشروع.

## الربط والتصحيح الموثّق

أمر إنتاج النواقص يحفظ salesOrderId وsalesLineIndex وهوية السطر المستهدف. ينتقل الرابط إلى الدفعة ثم حركة المخزون، مع بقاء barcode الدفعة دائمًا وbarcode طلب البيع ثابتًا. التخصيص عند الصرف من لوت فعلي مطابق أو من إنتاج النواقص المخصص لنفس السطر، لا من لوت غير مرتبط. حساب المتبقي يعتمد allocations وحركاته ولا يكتفي بتعديل الكمية على سطر الطلب.

record.correct للأدمن فقط، على id/version الأصل وبـmode cancel أو replace وreason وsignature وreplacement عند الاستبدال. correction مستقل applied، يحمل targetId/originalId وoriginalSnapshot وcorrectedAt/correctedBy وstockMovementIds وfinancialEffects وreplacementId عند وجوده. لا تغيير صامت في الأصل المالي؛ stock compensation correction_in/correction_out مربوطة بـoriginalMovementId. جداول الحركة تستخدم movement_type VARCHAR(20)، وتقوم ensureOperationsSchema بترقية العمود القديم ذي السعة10 صراحة دون تعديل الجداول التاريخية أو بيانات الحسابات.

الفاتورة تعكس تخصيصاتها الفعلية وتُراجع مرتجعاتها والمتبقي. المرتجع يعكس كميته من المخزون فقط إذا توفر الرصيد. التحصيل يعكس المبلغ. المحرك يدعم استبدالًا ذريًا لهذه الفروع وتعديل المستقبل الآمن لكمية/موعد أمر إنتاج أو المطلوب بنفس بنود العهد دون تغيير الهوية أو عكس المصروف/المنتج. التراجع العام عن دفعة أو مرحلة أو تخزين غير مدعوم ويُرفض صراحة. components/operations-correction.tsx تعرض إلغاء الأثر المالي للأدمن في المبيعات والمرتجعات مع مراجعة ثم تأكيد، لا توهم بوجود تراجع عام.

تقارير المال تحتفظ بالأصل في تاريخ فاتورته/سنده وتضيف دلتا الأصل السالبة في correctedAt، وتحتسب البديل المستقل مرة واحدة على تاريخه. مصادر حركة المخزون تحل الحدث المطابق للوقت والمنفذ ومفتاح الأمر والإجراء، ولا تسترجع مستندًا أو توقيعًا حُجب بصلاحيات snapshot. أرصدة بداية/نهاية الفترة تشمل إشارات الحركات التعويضية الحقيقية.

goal.save يثبت هوية المُعدّ ووقت/نسخة توقيعه. goal.signManager يُنفذ من حساب مدير ثانٍ مخوّل من نفس القسم أو الأدمن، وليس صاحب/مُعدّ الهدف نفسه، ويحفظ managerSignatureActorId/managerSignedAt/managerSignedVersion. التعديل يلغي اعتماد النسخة السابقة. components/operations-commercial/goal-signing.tsx تُركّب بمفتاح id:version حتى لا ينتقل الرسم إلى نسخة أحدث صامتًا. قراءة الهدف المعيّن عبر المؤشرات لا تمنح صلاحية كتابة التخطيط.

## أدلة التحقق وحدودها

الاختبارات المالية والمخزنية على TiDB معزولة، بما فيها ترقية العمود، مسارا الإنتاج إلى الملصقات والمخزون، إنتاج النواقص إلى اللوت الفعلي، التزامن وإعادة المحاولة، الإلغاء والاستبدال، رفض الرصيد السالب، ومقارنات الفترات. اختبار الدخول بالحسابات الـ25 تم على نسخ مشفرة معزولة. تجربة متصفح بحساب اختباري مستقل أثبتت الدخول والرئيسية ذات8وحدات والتنقل إلى الأمر وبقاء3درزن+0زوج=36زوج والبحث في القائمة. لا تثبت تجربة الويب تشغيل الكاميرا أو المرفقات على جهاز فعلي ولا نسخة APK. خدمة AI أعادت412؛ الحسابات والتقارير لا تعتمد على نجاحها.

التحقق النهائي بعد الدمج: 506 اختبارات ناجحة في88ملفًا على قاعدة معزولة (اختباران حيّان تاريخيان اختياريان متجاوزان)، ثم142اختبارًا مركزًا ناجحًا في8ملفات بعد إضافة توقيع المدير المستقل. فحص TypeScript والبناء الإنتاجي للويب والخادم ناجحان. scripts/operations-ui-smoke.py يُرفض خارج harness المعزول؛ اختبر فشل كلمة المرور مع بقاء الحقول والخطأ، ثم دخولًا حقيقيًا بحساب اختباري، وثماني وحدات، ومقاسات1366×768 و768×1024 و390×844 بلا تجاوز أفقي للرئيسية، و3درزن+0زوج=36زوج، وبحثًا واختيارًا من قائمة نوع المنتج، وصفر أخطاء JavaScript. مخرجات الصور تحت.webdev/validation ليست بيانات مصنع ولا إثبات تشغيل native.

تهيئة الحركة الإضافية النهائية أكدت25حسابًا وصفر مستندات وأحداث وحركات فيv2، مع عدم إدخال أي سجلات اختبار إلى قاعدة المصنع. حفظ النسخة فيmain لا يساوي نشرها؛ publishing.auto_publish=false.

تمت معالجة سببي فراغات الجوال برمجيًا: عرض بطاقة الرئيسية يحسب مساحة المحتوى الصافية بعد الهوامش والفواصل بدل نسبة48.5% التي لا تستوعب فاصل12px على390px. عرض التخطيط الآن عمودان للهاتف وثلاثة للتابلت وأربعة للكمبيوتر، وعنوان المتابعة فوق الأزرار في الهاتف. تمت إزالة flexBasis/flexGrow من Field/Select/Quantity في السياق الرأسي؛ يطبّق Row تمددها في الاتجاه الأفقي فقط. حقلا الدرزن والزوج compact في صف واحد. اختبار الواجهة يرفض اختلاف موضع أول بطاقتين رأسيًا، أو انفصال حقلي الكمية، أو ارتفاع حقل البحث المفرد فوق120px، أو تمرير أفقي غير لازم.

تحقق إصلاح الدخول:73اختبارًا متأثرًا ناجحًا في6ملفات، وفحصTypeScript وبناء الويب والخادم ناجحان. تجربة المعاينة8328 بحساب اصطناعي/API معزول أثبتت بقاء404 برسالة مفهومة وبقاء كلمة المرور الخاطئة ثم نجاح الدخول وقراءةoperations.snapshot وصفر أخطاءJavaScript. تحقق متصفح مستقل من8328 إلىAPI3000 الحقيقي بإدخال فارغ أعاد400JSON منظمًا، دون الوصول إلى سجلات الحسابات أو تغييرها؛ هذا يثبت الوصول وCORS وليس دخول حساب المصنع. لا نشر عام ولاAPK ولا تغيير لكلمة مرور المستخدم ضمن الإصلاح.

تحقق استعادة الدليل في16ديسمبر:37اختبارًا أساسيًا ناجحًا و4اختباراتMySQL معزولة أثبتت التراجع الكامل عند فشل الكتابة في المنتصف، وعدم تغيير أي عمود منusers أو الأرشيف، وعدم إعادة الحركات، وثبات الهوية والإصدار عند تكرار الاستعادة. اختبار واجهة الويب المنشورة مع تحويل جميعAPI إلى خادم معزول أثبت ظهور23ماكينة واختيارLT2 و3ورديات واختيار«ليلية» وتحميل إدارة الموظفين وصفر أخطاءJavaScript. التنفيذ المصرح به على قاعدة المصنع أضاف23ماكينة و3ورديات مرجعية فقط؛25حسابًا محفوظًا وصفر حركات وصفر مستندات تشغيلية. لم يبدأ نشر جديد أوAPK؛ القوائم أصبحت في قاعدة البيانات التي يقرأها التطبيق المنشور الحالي.

الفحص النهائي للاستعادة:نجحت18تجربة قاعدة معزولة مشتركة، منها4للاستعادة و14للمستودع القائم، دون تعارض قواعد الاختبار. نجحTypeScript والبناء الإنتاجي وفحصgit diff. بعد التنفيذ على المصنع، أكدت قراءةsnapshot بهويتي الأدمن ومدير الإنتاج الفعليتين23ماكينة و3ورديات و25موظفًا، وصفر مستندات تشغيلية وحركات، دون تسجيل دخول أو تعديل حساب. أعاد الفحص الجاف قائمة استعادة فارغة؛ المراجع لا تحتاج إعادة إضافة.

تحقق مسار الأمر في17ديسمبر:103اختبارات مركزة ناجحة للمحرك والأيقونات والتقارير وعقد الحفظ.25اختبارًا على قاعدة معزولة اختبرت تعيين مدير الإنتاج الفعلي والتراجع الكامل إذا فشل حدث التحويل، وإعادة المحاولة بعد تعطيل المستلم دون تكرار، والإنتاج المباشر للعينة بلا طلب خيوط، وطلب مواد خام اختياري مرتبط بالأمر، ومنع التعديل بعد بدء الإنتاج. نموذج الواجهة يرسلplanId:null عند اختيار«بدون ربط هدف»؛ كانvalidateTargets يرفضها كهدف غير موجود. أصبحnull اختيارًا صحيحًا لإلغاء الربط، ويظل المرجع غير الفارغ خاضعًا للتحقق. تغطي اختبارات الحفظ البيانات الفعلية هذه. لم تُعدّل حسابات المصنع أو حركاته ولم يبدأ نشر أوAPK.

اختبار الواجهة على المعاينة الفعلية مع تحويل جميعAPI إلى خادم معزول نجح:أمر الإنتاج يسبق الإنتاج بصريًا على390/768/1366، وحفظ عينة36زوجًا بتوقيع مرسوم أرسلorder.submit مرة واحدة، وظهر بتفاصيله وتعليماته لمدير إنتاج اختباري مستقل. زر طلب المواد حدد نفس أمر الإنتاج مسبقًا، وزر التنفيذ فتح تشغيل الإنتاج مع الأمر المختار وخيار الإنتاج المباشر بلا عهدة، والمكائن والورديات قابلتان للاختيار. صفر أخطاءJavaScript وصفر كتابات مصنع. تم انتظار استقرار المقاس قبل قياس الأيقونات واستخدام نافذة الاختيار الحقيقية بدل افتراضHTML select. الصور تحت.webdev/validation بيانات اصطناعية معزولة وليست سجلات المصنع.
