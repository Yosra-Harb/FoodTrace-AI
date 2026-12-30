import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, Bot, BookMarked, Send } from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { queryKnowledgeAssistant, type AssistantCitation } from '../../domain/assistantEngine';
import { useI18n } from '../../i18n/I18nContext';
import type { PageRoute } from '../../types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: AssistantCitation[];
  suggestedRoute?: { route: PageRoute; label: string };
  insufficientEvidence?: boolean;
}

interface AssistantPageProps {
  onNavigate: (route: PageRoute) => void;
}

export const AssistantPage: React.FC<AssistantPageProps> = ({ onNavigate }) => {
  const { db } = useAppData();
  const { language, isRtl, t } = useI18n();
  const ArrowIcon = isRtl ? ArrowLeft : ArrowRight;

  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: t(
        'مرحبًا بك في المساعد المعرفي لـ FoodTrace AI. أستطيع البحث في المنتجات المسجلة، القيم الغذائية، الدفعات القريبة من الانتهاء، إرشادات التخزين، والمواصفات المرجعية دون اختراع أي بيانات غير موثقة.',
        'Welcome to the FoodTrace AI Knowledge Assistant. I can retrieve registered products, nutrition facts, approaching-expiry batches, storage rules, and standard references strictly from verified records.'
      ),
    },
  ]);

  const quickPrompts = [
    {
      ar: 'ما هي الدفعات القريبة من الانتهاء أو المنتهية؟',
      en: 'Which batches are expired or approaching expiry?',
    },
    {
      ar: 'ما هي المنتجات التي ينقصها التوثيق أو القيم الغذائية؟',
      en: 'Which products have missing documentation or nutrition?',
    },
    {
      ar: 'أعطني القيم الغذائية لزيت الزيتون',
      en: 'Show nutrition facts for Olive Oil',
    },
    {
      ar: 'ما هي تعليمات التخزين للبنة البلدية؟',
      en: 'What are the storage instructions for Labneh?',
    },
    {
      ar: 'ابحث عن الدفعة B-DRY-2026-14',
      en: 'Lookup batch B-DRY-2026-14',
    },
  ];

  const submitQuery = (queryText: string) => {
    const trimmed = queryText.trim();
    if (!trimmed) return;

    const result = queryKnowledgeAssistant(trimmed, {
      products: db.products,
      batches: db.batches,
      standards: db.standards,
      inspections: db.inspections,
      storageInstructions: db.storageInstructions,
      warningDays: db.settings.expiryWarningDays,
      language,
    });

    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', text: trimmed },
      {
        id: `a-${Date.now() + 1}`,
        role: 'assistant',
        text: result.answer,
        citations: result.citations,
        suggestedRoute: result.suggestedRoute,
        insufficientEvidence: result.insufficientEvidence,
      },
    ]);
    setInput('');
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Bot className="h-5 w-5 text-[#064E3B]" aria-hidden="true" />
              <h2 className="text-lg font-bold text-[#0F172A]">
                {t('المساعد الغذائي الذكي', 'Smart Food Assistant')}
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'وضع الاسترجاع المعرفي المحدد (Knowledge-Based Assistant): يعتمد حصريًا على السجلات المخزنة في المنصة ولا يقدم استشارات طبية أو شهادات سلامة.',
                'Knowledge-Based Retrieval Mode: Operates deterministically over stored platform records. Does not fabricate facts or replace lab testing.'
              )}
            </p>
          </div>
          <span className="text-xs font-medium text-[#064E3B] whitespace-nowrap">
            {t('مستقل عن الإنترنت · محرك معرفي حتمي', 'Offline-Capable · Deterministic Engine')}
          </span>
        </div>

        {/* Quick Prompts */}
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          {quickPrompts.map((qp, idx) => {
            const label = language === 'ar' ? qp.ar : qp.en;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => submitQuery(label)}
                className="rounded-lg border border-slate-200 bg-[#F8FAFC] px-3 py-1.5 text-xs text-slate-700 hover:border-[#059669] hover:text-[#064E3B]"
              >
                {label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Conversation Area */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="max-h-[480px] overflow-y-auto p-5 space-y-4">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-2xl rounded-xl border p-4 text-xs leading-relaxed ${
                  msg.role === 'user'
                    ? 'border-[#064E3B] bg-[#064E3B] text-white'
                    : msg.insufficientEvidence
                      ? 'border-amber-200 bg-amber-50/70 text-amber-950'
                      : 'border-slate-200 bg-[#F8FAFC] text-[#0F172A]'
                }`}
              >
                <p className="whitespace-pre-line">{msg.text}</p>

                {msg.citations && msg.citations.length > 0 && (
                  <div className="mt-3 border-t border-slate-200/80 pt-2.5">
                    <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1 mb-1.5">
                      <BookMarked className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('السجلات المرجعية المرتبطة:', 'Referenced Source Records:')}</span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {msg.citations.map((cit) => (
                        <button
                          key={`${cit.type}-${cit.id}`}
                          type="button"
                          onClick={() => onNavigate(cit.targetRoute)}
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#064E3B] hover:border-[#059669]"
                        >
                          {cit.label}
                          {cit.isDemo ? ` (${t('تجريبي', 'Demo')})` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {msg.suggestedRoute && (
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => onNavigate(msg.suggestedRoute!.route)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#064E3B] hover:underline"
                    >
                      <span>{msg.suggestedRoute.label}</span>
                      <ArrowIcon className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitQuery(input);
          }}
          className="flex items-center gap-2 border-t border-slate-200 p-4"
        >
          <label htmlFor="assistant-query" className="sr-only">
            {t('اكتب سؤالك هنا', 'Type your question')}
          </label>
          <input
            id="assistant-query"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t(
              'اسأل عن منتج، قيمة غذائية، رقم دفعة، تخزين، أو نواقص التوثيق...',
              'Ask about a product, nutrition fact, batch number, storage, or missing docs...'
            )}
            className="flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs text-[#0F172A]"
          />
          <button
            type="submit"
            disabled={!input.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#059669] disabled:opacity-50 whitespace-nowrap"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('إرسال', 'Send')}</span>
          </button>
        </form>
      </section>
    </div>
  );
};
