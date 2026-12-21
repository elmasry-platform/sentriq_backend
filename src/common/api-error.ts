import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../identity/supabase-auth.guard';

/**
 * The machine codes of CONTRACT.md §7 plus the per-endpoint codes the contract names, each with the HTTP status the
 * contract fixes, an English message and the Arabic message the contract's envelope carries. One catalogue, so a new
 * route cannot invent a code that the UI has no text for.
 */
export type ErrorCode =
  | 'validation_failed'
  | 'reason_required'
  | 'assignee_equals_reviewer'
  | 'contractor_company_required'
  | 'multiple_primary_engagements'
  | 'required_answers_missing'
  | 'site_required'
  | 'org_unit_required'
  | 'org_unit_site_mismatch'
  | 'site_not_in_tenant'
  | 'empty_note'
  | 'unknown_question'
  | 'form_not_published'
  | 'invalid_duration'
  | 'rationale_required'
  | 'expiry_in_past'
  | 'deny_reason_required'
  | 'invalid_tenant_id'
  | 'invalid_cursor'
  | 'invalid_limit'
  | 'unauthenticated'
  | 'capability_denied'
  | 'owner_only'
  | 'self_closure_forbidden'
  | 'site_outside_delegation'
  | 'notes_only_scope_required'
  | 'not_found'
  | 'company_not_found'
  | 'company_suspended'
  | 'finding_not_found'
  | 'person_not_found'
  | 'person_without_membership'
  | 'ambiguous_person'
  | 'entitlement_not_found'
  | 'ambiguous_entitlement'
  | 'operator_not_found'
  | 'ambiguous_operator'
  | 'invitation_not_found'
  | 'ambiguous_invitation'
  | 'template_not_found'
  | 'stale_revision'
  | 'invalid_transition'
  | 'code_taken'
  | 'email_exists'
  | 'operator_invitation_required'
  | 'invitation_pending'
  | 'not_resendable'
  | 'scope_not_grantable'
  | 'published_immutable'
  | 'already_published'
  | 'already_submitted'
  | 'inspection_not_in_progress'
  | 'duplicate_action'
  | 'copy_conflict'
  | 'cannot_deactivate_owner'
  | 'too_large'
  | 'entitlement_inactive'
  | 'forbidden'
  | 'busy_retry'
  | 'database_error'
  | 'database_timeout'
  | 'internal_error';

interface ErrorSpec {
  status: number;
  message: string;
  messageAr: string;
}

/** CONTRACT.md §7 is the source of the status and the English text; the Arabic column is the messageAr draft. */
export const ERROR_SPECS: Record<ErrorCode, ErrorSpec> = {
  company_suspended: { status: 409, message: 'This company is suspended. A platform operator has to re-enable it before anyone can work in it.', messageAr: 'هذه الشركة موقوفة. يجب أن يعيد مشغّل المنصة تفعيلها قبل أن يعمل فيها أحد.' },
  validation_failed: { status: 400, message: 'Some fields are missing or invalid. Check the highlighted fields and try again.', messageAr: 'بعض الحقول ناقصة أو غير صالحة. تحقق من الحقول المحددة ثم حاول مرة أخرى.' },
  reason_required: { status: 400, message: 'A reason is required for this change.', messageAr: 'يلزم إدخال سبب لهذا التغيير.' },
  assignee_equals_reviewer: { status: 400, message: 'The assignee and the independent closure reviewer must be different people.', messageAr: 'يجب أن يكون المسؤول ومراجع الإغلاق المستقل شخصين مختلفين.' },
  contractor_company_required: { status: 400, message: 'A contractor company is required for a contractor worker.', messageAr: 'شركة المقاولات إلزامية لعامل المقاول.' },
  multiple_primary_engagements: { status: 400, message: 'A worker can have only one primary engagement.', messageAr: 'لا يمكن أن يحمل العامل أكثر من ارتباط أساسي واحد.' },
  required_answers_missing: { status: 400, message: 'Some required questions are unanswered.', messageAr: 'هناك أسئلة إلزامية لم تتم الإجابة عنها.' },
  site_required: { status: 400, message: 'A site is required.', messageAr: 'الموقع إلزامي.' },
  org_unit_required: { status: 400, message: 'An organizational unit is required.', messageAr: 'الوحدة التنظيمية إلزامية.' },
  org_unit_site_mismatch: { status: 400, message: 'The organizational unit is not linked to this site.', messageAr: 'الوحدة التنظيمية غير مرتبطة بهذا الموقع.' },
  site_not_in_tenant: { status: 400, message: 'This site does not belong to the active company.', messageAr: 'هذا الموقع لا يخص الشركة النشطة.' },
  empty_note: { status: 400, message: 'The note cannot be empty.', messageAr: 'لا يمكن أن تكون الملاحظة فارغة.' },
  unknown_question: { status: 400, message: 'The answer refers to a question that is not on this form.', messageAr: 'الإجابة تشير إلى سؤال غير موجود في هذا النموذج.' },
  form_not_published: { status: 400, message: 'Only a published form can start an inspection.', messageAr: 'لا يمكن بدء تفتيش إلا من نموذج منشور.' },
  invalid_duration: { status: 400, message: 'The duration must be between 1 and 3650 days.', messageAr: 'يجب أن تكون المدة بين 1 و3650 يوماً.' },
  rationale_required: { status: 400, message: 'A governance rationale is required for an exception.', messageAr: 'يلزم إدخال مبرر حوكمي للاستثناء.' },
  expiry_in_past: { status: 400, message: 'The expiry date must be in the future.', messageAr: 'يجب أن يكون تاريخ الانتهاء في المستقبل.' },
  deny_reason_required: { status: 400, message: 'A reason is required when a rule is set to denied.', messageAr: 'يلزم إدخال سبب عند ضبط القاعدة على الرفض.' },
  invalid_tenant_id: { status: 400, message: 'The company context is missing or not valid.', messageAr: 'سياق الشركة ناقص أو غير صالح.' },
  invalid_cursor: { status: 400, message: 'The page cursor is not valid.', messageAr: 'مؤشر الصفحة غير صالح.' },
  invalid_limit: { status: 400, message: 'The page size must be between 1 and 100.', messageAr: 'يجب أن يكون حجم الصفحة بين 1 و100.' },
  unauthenticated: { status: 401, message: 'Please sign in again.', messageAr: 'يرجى تسجيل الدخول مرة أخرى.' },
  capability_denied: { status: 403, message: 'You do not have permission to do this.', messageAr: 'ليس لديك صلاحية للقيام بذلك.' },
  owner_only: { status: 403, message: 'Only the Platform Owner can do this.', messageAr: 'مالك المنصة وحده يمكنه القيام بذلك.' },
  self_closure_forbidden: { status: 403, message: 'The assignee of a corrective action can never close it. An independent reviewer must verify the closure.', messageAr: 'لا يمكن لمن أسند إليه الإجراء التصحيحي إغلاقه. يجب أن يتحقق مراجع مستقل من الإغلاق.' },
  site_outside_delegation: { status: 403, message: 'This site is outside your delegated scope.', messageAr: 'هذا الموقع خارج النطاق المفوّض إليك.' },
  notes_only_scope_required: { status: 403, message: 'Supervisor access on this engagement allows reading and adding notes only.', messageAr: 'صلاحية المشرف على هذا الارتباط تتيح القراءة وإضافة الملاحظات فقط.' },
  not_found: { status: 404, message: 'This item was not found in the active company.', messageAr: 'هذا العنصر غير موجود في الشركة النشطة.' },
  company_not_found: { status: 404, message: 'This company was not found.', messageAr: 'هذه الشركة غير موجودة.' },
  person_not_found: { status: 404, message: 'No person with that address was found in this company.', messageAr: 'لا يوجد شخص بهذا البريد الإلكتروني في هذه الشركة.' },
  // A person row exists but carries no membership in this company, so nothing can be attached to them yet.
  person_without_membership: { status: 409, message: 'This person has no access to the company yet, so a capability rule cannot be attached to them.', messageAr: 'هذا الشخص ليس لديه وصول إلى الشركة بعد، لذلك لا يمكن إسناد قاعدة صلاحية إليه.' },
  ambiguous_person: { status: 409, message: 'More than one person in this company uses that address. Choose the person by their id.', messageAr: 'أكثر من شخص في هذه الشركة يستخدم هذا البريد الإلكتروني. اختر الشخص بمعرّفه.' },
  entitlement_not_found: { status: 404, message: 'This company has no module row for that key.', messageAr: 'لا يوجد لهذه الشركة صف وحدة بهذا المفتاح.' },
  ambiguous_entitlement: { status: 409, message: 'More than one module row matches that key. Choose the row by its id.', messageAr: 'أكثر من صف وحدة يطابق هذا المفتاح. اختر الصف بمعرّفه.' },
  operator_not_found: { status: 404, message: 'No platform operator with that address was found.', messageAr: 'لا يوجد مشغّل منصة بهذا البريد الإلكتروني.' },
  ambiguous_operator: { status: 409, message: 'More than one platform operator uses that address. Choose the operator by their id.', messageAr: 'أكثر من مشغّل منصة يستخدم هذا البريد الإلكتروني. اختر المشغّل بمعرّفه.' },
  invitation_not_found: { status: 404, message: 'No invitation for that address was found in this company.', messageAr: 'لا توجد دعوة لهذا البريد الإلكتروني في هذه الشركة.' },
  ambiguous_invitation: { status: 409, message: 'More than one invitation matches that address. Choose the invitation by its id.', messageAr: 'أكثر من دعوة تطابق هذا البريد الإلكتروني. اختر الدعوة بمعرّفها.' },
  finding_not_found: { status: 404, message: 'This finding was not found in the active company.', messageAr: 'هذه الملاحظة غير موجودة في الشركة النشطة.' },
  template_not_found: { status: 404, message: 'This library template was not found.', messageAr: 'هذا النموذج في المكتبة غير موجود.' },
  stale_revision: { status: 409, message: 'Someone else changed this record. Reload it and make your change again.', messageAr: 'قام شخص آخر بتعديل هذا السجل. أعد تحميله ونفّذ تعديلك مرة أخرى.' },
  invalid_transition: { status: 409, message: 'This record cannot move to that state from where it is now.', messageAr: 'لا يمكن نقل هذا السجل إلى هذه الحالة من وضعه الحالي.' },
  code_taken: { status: 409, message: 'This code is already used in the active company.', messageAr: 'هذا الرمز مستخدم بالفعل في الشركة النشطة.' },
  email_exists: { status: 409, message: 'This email address is already registered.', messageAr: 'هذا البريد الإلكتروني مسجل بالفعل.' },
  operator_invitation_required: { status: 409, message: 'This address has no account yet. Issue a platform invitation to it first, then add the operator.', messageAr: 'لا يوجد حساب لهذا البريد الإلكتروني بعد. أصدر دعوة من المنصة إليه أولاً، ثم أضف المشغّل.' },
  invitation_pending: { status: 409, message: 'An invitation for this email address is already pending.', messageAr: 'توجد دعوة معلّقة بالفعل لهذا البريد الإلكتروني.' },
  not_resendable: { status: 409, message: 'Only an expired invitation can be resent.', messageAr: 'لا يمكن إعادة إرسال إلا الدعوة المنتهية.' },
  scope_not_grantable: { status: 409, message: 'This rule cannot be set at that scope.', messageAr: 'لا يمكن ضبط هذه القاعدة على ذلك النطاق.' },
  published_immutable: { status: 409, message: 'A published revision cannot be edited. Clone it to make changes.', messageAr: 'لا يمكن تعديل إصدار منشور. استنسخه لإجراء التغييرات.' },
  already_published: { status: 409, message: 'This revision is already published.', messageAr: 'هذا الإصدار منشور بالفعل.' },
  already_submitted: { status: 409, message: 'This inspection was already submitted.', messageAr: 'تم إرسال هذا التفتيش بالفعل.' },
  inspection_not_in_progress: { status: 409, message: 'Only an inspection in progress can be changed.', messageAr: 'لا يمكن تعديل إلا تفتيش قيد التنفيذ.' },
  duplicate_action: { status: 409, message: 'A corrective action for this finding already exists with the same title.', messageAr: 'يوجد إجراء تصحيحي لهذه الملاحظة بالعنوان نفسه.' },
  copy_conflict: { status: 409, message: 'This template was already copied into the company forms.', messageAr: 'تم نسخ هذا النموذج إلى نماذج الشركة بالفعل.' },
  cannot_deactivate_owner: { status: 409, message: 'The Platform Owner cannot be deactivated.', messageAr: 'لا يمكن تعطيل مالك المنصة.' },
  too_large: { status: 413, message: 'This file is larger than the limit for this record.', messageAr: 'هذا الملف أكبر من الحد المسموح لهذا السجل.' },
  entitlement_inactive: { status: 422, message: 'This module is not enabled for the active company.', messageAr: 'هذه الوحدة غير مفعّلة للشركة النشطة.' },
  forbidden: { status: 403, message: 'You do not have permission to do this.', messageAr: 'ليس لديك صلاحية للقيام بذلك.' },
  busy_retry: { status: 503, message: 'The system is busy. Try again in a moment.', messageAr: 'النظام مشغول. حاول مرة أخرى بعد قليل.' },
  database_error: { status: 502, message: 'Something went wrong on our side. Try again, and contact support if it continues.', messageAr: 'حدث خطأ من جانبنا. حاول مرة أخرى، وتواصل مع الدعم إذا استمر الخطأ.' },
  database_timeout: { status: 504, message: 'The request took too long. Try again in a moment.', messageAr: 'استغرق الطلب وقتاً طويلاً. حاول مرة أخرى بعد قليل.' },
  internal_error: { status: 500, message: 'Something went wrong on our side. Try again, and contact support if it continues.', messageAr: 'حدث خطأ من جانبنا. حاول مرة أخرى، وتواصل مع الدعم إذا استمر الخطأ.' },
};

/** An HttpException whose body is already the code + the two messages the filter re-wraps. */
export function apiError(code: ErrorCode, details?: Record<string, unknown>, overrides?: { message?: string; messageAr?: string }): HttpException {
  const spec = ERROR_SPECS[code];
  const body: Record<string, unknown> = {
    code,
    message: overrides?.message ?? spec.message,
    messageAr: overrides?.messageAr ?? spec.messageAr,
  };
  if (details && Object.keys(details).length > 0) body.details = details;
  return new HttpException(body, spec.status);
}

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
/** The guard's own messages, which the pre-journey routes already answer with. */
const AUTH_MESSAGES = new Set(['bearer_token_required', 'invalid_or_expired_token', 'invalid_token_payload']);

function codeExists(value: string): boolean {
  return Object.prototype.hasOwnProperty.call(ERROR_SPECS, value);
}

function requestIdOf(req: AuthenticatedRequest & { headers: Record<string, string | string[] | undefined> }): string {
  const header = req.headers['x-request-id'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && REQUEST_ID.test(value) ? value : randomUUID();
}

/** Field errors from the global ValidationPipe, in the shape CONTRACT.md's validation_failed carries. */
function validationFields(message: unknown): Array<{ field: string; constraints: string[] }> | null {
  if (!Array.isArray(message)) return null;
  return message.map((m) => {
    const text = typeof m === 'string' ? m : '';
    const [field, ...rest] = text.split(' ');
    return { field, constraints: [rest.join(' ').trim() || text] };
  });
}

/**
 * CONTRACT.md §0 error envelope: `{ code, error: { code, message, messageAr, details, requestId } }`. The flat `code`
 * stays at the top level so the UI error table (docs/api-contract-forms.md) keeps working for every existing route.
 * Applied to the routes this change adds; the older routes keep their documented flat body.
 */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<AuthenticatedRequest>();
    const requestId = requestIdOf(req);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: string = 'internal_error';
    let message: string | undefined;
    let messageAr: string | undefined;
    let details: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const obj = body as Record<string, unknown>;
        if (typeof obj.code === 'string') code = obj.code;
        if (typeof obj.message === 'string') message = obj.message;
        else {
          const fields = validationFields(obj.message);
          if (fields) {
            code = 'validation_failed';
            details = { fields };
          }
        }
        if (typeof obj.messageAr === 'string') messageAr = obj.messageAr;
        if (obj.details !== undefined && details === undefined) details = obj.details;
      }
    } else {
      this.logger.error(`unhandled: ${exception instanceof Error ? exception.message : 'unknown'}`);
    }

    // A service that throws `new ForbiddenException('not_permitted')` names a code in its message: use it when the body
    // carries no code of its own, so the envelope and the flat body agree on the machine code.
    if (code === 'internal_error' && typeof message === 'string' && codeExists(message)) code = message;
    if (code === 'internal_error' && typeof message === 'string' && AUTH_MESSAGES.has(message)) code = 'unauthenticated';

    const spec = (ERROR_SPECS as Record<string, ErrorSpec | undefined>)[code];
    if (spec) {
      status = status === HttpStatus.INTERNAL_SERVER_ERROR ? spec.status : status;
      message = message ?? spec.message;
      messageAr = messageAr ?? spec.messageAr;
    }
    if (message === undefined) message = ERROR_SPECS.internal_error.message;
    if (messageAr === undefined) messageAr = ERROR_SPECS.internal_error.messageAr;

    const payload: Record<string, unknown> = { code, message, messageAr, requestId };
    if (details !== undefined) payload.details = details;

    res.status(status).json({ code, error: payload });
  }
}
