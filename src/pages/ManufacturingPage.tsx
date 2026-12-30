import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckSquare, Factory, Film, Play, RefreshCw } from 'lucide-react';
import { useAppData } from '../app/AppDataContext';
import { DEFAULT_VIDEO_PATH, MANUFACTURING_STAGES_CONFIG } from '../config/constants';
import { useI18n } from '../i18n/I18nContext';
import { isSafeAssetPathOrUrl } from '../utils/security';

export const ManufacturingPage: React.FC = () => {
  const { db } = useAppData();
  const { language, t } = useI18n();

  const [selectedStage, setSelectedStage] = useState<number>(1);
  const [videoMissing, setVideoMissing] = useState<boolean>(false);

  const rawVideoPath = db.settings.manufacturingVideoPath || DEFAULT_VIDEO_PATH;
  const videoPath = isSafeAssetPathOrUrl(rawVideoPath) ? rawVideoPath : DEFAULT_VIDEO_PATH;

  useEffect(() => {
    setVideoMissing(false);
  }, [videoPath]);

  const activeStage =
    MANUFACTURING_STAGES_CONFIG.find((s) => s.step === selectedStage) ??
    MANUFACTURING_STAGES_CONFIG[0];

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Factory className="h-5 w-5 text-[#064E3B]" aria-hidden="true" />
              <h2 className="text-lg font-bold text-[#0F172A]">
                {t('مراحل التصنيع وضبط الجودة', 'Manufacturing Process & Video Walkthrough')}
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'ملاحظة توضيحية: تمثل المراحل التالية نموذجًا إرشاديًا عامًا لخطوط التصنيع الغذائي، وتختلف الإجراءات الفعلية باختلاف كل منتج ومصنع.',
                'Illustrative Notice: The stages below represent a configurable reference timeline. Actual industrial procedures vary by product and facility.'
              )}
            </p>
          </div>
          <span className="font-mono-num text-xs text-slate-500">
            {t('مسار الفيديو المهيأ:', 'Configured Path:')} {videoPath}
          </span>
        </div>
      </section>

      {/* Interactive 7-Stage Timeline */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
        <h3 className="text-sm font-semibold text-[#0F172A]">
          {t('المخطط الزمني لمراحل التصنيع (7 محطات قابلة للتخصيص)', 'Configurable Manufacturing Timeline (7 Stages)')}
        </h3>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-7">
          {MANUFACTURING_STAGES_CONFIG.map((stage) => {
            const isSelected = stage.step === selectedStage;
            return (
              <button
                key={stage.step}
                type="button"
                onClick={() => setSelectedStage(stage.step)}
                aria-pressed={isSelected}
                className={`flex flex-col justify-between rounded-xl border p-3.5 text-start transition-colors ${
                  isSelected
                    ? 'border-[#064E3B] bg-[#ECFDF5] text-[#064E3B]'
                    : 'border-slate-200 bg-[#F8FAFC] text-slate-700 hover:border-[#059669]'
                }`}
              >
                <span className="font-mono-num text-xs font-bold text-[#D4A853]">
                  0{stage.step}
                </span>
                <span className="mt-2 text-xs font-semibold leading-snug">
                  {language === 'ar' ? stage.titleAr : stage.titleEn}
                </span>
              </button>
            );
          })}
        </div>

        {/* Selected Stage Details */}
        <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-base font-bold text-[#0F172A]">
              {activeStage.step}. {language === 'ar' ? activeStage.titleAr : activeStage.titleEn}
            </h4>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#064E3B]">
              <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{language === 'ar' ? activeStage.checkpointAr : activeStage.checkpointEn}</span>
            </span>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {language === 'ar' ? activeStage.descAr : activeStage.descEn}
          </p>
        </div>
      </section>

      {/* Responsive Video Player Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
              <Film className="h-4 w-4 text-[#059669]" aria-hidden="true" />
              <span>{t('فيديو مراحل التصنيع والتتبع الغذائي', 'Manufacturing Process Video')}</span>
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              {t(
                'مهيأ لتشغيل ملف MP4 محلي (45–60 ثانية) مع دعم الترجمة العربية والهواتف المحمولة.',
                'Configured for a local 45–60s MP4 walkthrough with Arabic captions and mobile playback.'
              )}
            </p>
          </div>
        </div>

        {!videoMissing ? (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-[#0F172A]">
            <video
              key={videoPath}
              controls
              preload="metadata"
              playsInline
              poster="/src/assets/images/video_poster_manufacturing_1795872535030.jpg"
              onError={() => setVideoMissing(true)}
              className="aspect-video w-full"
            >
              <source src={videoPath} type="video/mp4" />
              <track
                kind="captions"
                srcLang="ar"
                label="العربية"
                src="/videos/food-manufacturing.vtt"
                default
              />
            </video>
          </div>
        ) : (
          <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-900">
            <img
              src="/src/assets/images/video_poster_manufacturing_1795872535030.jpg"
              alt={t('ملصق تعريفي لمراحل التصنيع', 'Manufacturing walkthrough poster')}
              className="aspect-video w-full object-cover opacity-35"
            />
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-white">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/15 backdrop-blur-sm">
                <Play className="h-6 w-6 text-[#D4A853]" aria-hidden="true" />
              </div>
              <h4 className="mt-3 text-base font-bold">
                {t('سيتم إضافة الفيديو التعريفي قريبًا', 'Manufacturing Video Will Be Added Soon')}
              </h4>
              <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-slate-200">
                {t(
                  `لم يتم رفع ملف الفيديو بعد إلى المسار (${videoPath}). عند تصدير الفيديو من Google Vids، ضعه في مجلد public${videoPath} ليظهر هنا تلقائيًا مع عناصر التحكم الكاملة.`,
                  `No video file has been placed at (${videoPath}) yet. Once exported from Google Vids, copy the MP4 into public${videoPath} and reload.`
                )}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-[11px]">
                  <AlertCircle className="h-3.5 w-3.5 text-[#D4A853]" aria-hidden="true" />
                  <span>{t('يمكن تغيير مسار الفيديو من صفحة الإعدادات', 'Video path configurable in Settings')}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setVideoMissing(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/20 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-white/30"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>{t('إعادة المحاولة', 'Retry')}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
