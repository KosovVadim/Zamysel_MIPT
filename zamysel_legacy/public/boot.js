(function () {
 'use strict';
 var boot=document.getElementById('boot'),message=document.getElementById('boot-message'),retry=document.getElementById('boot-retry');
 function failed(){if(boot&&!boot.hidden){message.textContent='Не удалось загрузить Замысел. Проверьте соединение и повторите попытку.';retry.hidden=false;}}
 var timer=setTimeout(failed,10000);
 retry.hidden=false;
 retry.addEventListener('click',function(){window.location.reload();});
 window.addEventListener('error',failed,true);
 window.zamyselReady=function(){clearTimeout(timer);boot.hidden=true;};
}());
